use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::features::customers;
use crate::features::users;
use crate::{
    error::AppError,
    list::{self, ListParams},
    state::AppState,
};

use crate::features::invoices::{service::RepairLineInput, types::CreatePaymentInput};

use super::{
    repository,
    types::{
        AssignStageInput, AssignmentRow, CreateRepairItemInput, CreateRepairsInput, CreatedRepairs,
        DismissSheetReprintsInput, MoveToStageInput, OrderDetail, OrderListItem, OrderRepair,
        OrderRow, OrderStageEntry, PaymentType, ProgressRow, RecordSheetPrintsInput,
        RepairListItem, RepairRow, RepairStatus, SetStageInput, StageRow, StageStatus,
        UpdateOrderInput, UpdateRepairInput,
    },
};

// A delivery stage only matters when the garment actually has to move. Produced
// at the branch the customer collects from — or with no production location
// recorded yet — there is nothing to deliver, so the stage is reported as not
// applicable instead of sitting there unfinished forever.
fn stage_applies(
    requires_delivery: bool,
    production_location_id: Option<Uuid>,
    receiving_location_id: Option<Uuid>,
) -> bool {
    if !requires_delivery {
        return true;
    }

    match (production_location_id, receiving_location_id) {
        (Some(production), Some(receiving)) => production != receiving,
        _ => false,
    }
}

// An explicit assignment (via PATCH /orders/:id) always wins. Absent one, a
// material stocked at exactly one usable location is inferred, so staff don't
// have to assign the obvious answer by hand — but a material split across
// several locations is left alone rather than guessed at, since there's
// nothing here to disambiguate it with.
fn effective_production(
    assigned_id: Option<Uuid>,
    assigned_name: Option<&str>,
    material_id: Option<Uuid>,
    single_location_materials: &HashMap<Uuid, (Uuid, String)>,
) -> (Option<Uuid>, Option<String>, bool) {
    if let Some(id) = assigned_id {
        return (Some(id), assigned_name.map(str::to_string), false);
    }

    match material_id.and_then(|id| single_location_materials.get(&id)) {
        Some((id, name)) => (Some(*id), Some(name.clone()), true),
        None => (None, None, false),
    }
}

// Chains each stage's start to the previous stage's finish, so the checklist
// reads as a timeline without a separate "start" action or column. A stage
// that doesn't apply is transparent to the chain — it never got acted on and
// never will, so it neither takes a start time nor blocks the next one from
// getting one. The chain stops at the first applicable stage still pending:
// that one gets a start (queued since); nothing further down the list does,
// since work hasn't reached it yet.
fn with_start_times(
    mut stages: Vec<OrderStageEntry>,
    pass_started_at: DateTime<Utc>,
) -> Vec<OrderStageEntry> {
    let mut previous_finish = pass_started_at;
    let mut reached_current = false;

    for stage in &mut stages {
        if !stage.applicable || reached_current {
            stage.started_at = None;
            continue;
        }

        stage.started_at = Some(previous_finish);

        match stage.completed_at {
            Some(completed_at) => previous_finish = completed_at,
            None => reached_current = true,
        }
    }

    stages
}

// Overlays the recorded actions onto the live catalog for one pass — the
// original build, or one repair's rework. `progress` is expected to be filtered
// to that pass already.
//
// A retired stage stays on the checklist if it was acted on before being
// retired, so an order's history doesn't rewrite itself when staff tidy the
// catalog. Catalog order (sort_order, then name) is preserved.
fn assemble_stages(
    catalog: &[StageRow],
    progress: &[ProgressRow],
    production_location_id: Option<Uuid>,
    receiving_location_id: Option<Uuid>,
) -> Vec<OrderStageEntry> {
    catalog
        .iter()
        .filter_map(|stage| {
            let recorded = progress.iter().find(|row| row.stage_id == stage.id);

            if !stage.is_active && recorded.is_none() {
                return None;
            }

            Some(OrderStageEntry {
                stage_id: stage.id,
                name: stage.name.clone(),
                sort_order: stage.sort_order,
                requires_delivery: stage.requires_delivery,
                applicable: stage_applies(
                    stage.requires_delivery,
                    production_location_id,
                    receiving_location_id,
                ),
                status: recorded
                    .map(|row| row.status.clone())
                    .unwrap_or_else(|| StageStatus::Pending.as_str().to_string()),
                // Filled in by `with_start_times` once the full pass is
                // assembled; assemble_stages only knows this one stage.
                started_at: None,
                completed_at: recorded.map(|row| row.completed_at),
                location_id: recorded.and_then(|row| row.location_id),
                location: recorded.and_then(|row| row.location.clone()),
                notes: recorded.and_then(|row| row.notes.clone()),
                // Filled in by `with_assignees`; assemble_stages doesn't see
                // assignments at all, since they're independent of progress.
                assignee_id: None,
                assignee_name: None,
            })
        })
        .collect()
}

// Overlays who's assigned onto an already-assembled checklist. Separate from
// assemble_stages because assignment has nothing to do with progress — a
// stage can be assigned whether it's pending, done, or skipped.
fn with_assignees(
    mut stages: Vec<OrderStageEntry>,
    assignments: &[AssignmentRow],
) -> Vec<OrderStageEntry> {
    for stage in &mut stages {
        if let Some(assignment) = assignments
            .iter()
            .find(|assignment| assignment.stage_id == stage.stage_id)
        {
            stage.assignee_id = Some(assignment.assignee_id.clone());
            stage.assignee_name = Some(assignment.assignee_name.clone());
        }
    }

    stages
}

// The first applicable stage nobody has acted on yet. `None` means the pass is
// finished — every stage is done, skipped, or doesn't apply.
fn current_stage_name(stages: &[OrderStageEntry]) -> Option<String> {
    stages
        .iter()
        .find(|entry| entry.applicable && entry.status == StageStatus::Pending.as_str())
        .map(|entry| entry.name.clone())
}

// Stamped when a repair is completed and cleared when it moves anywhere else,
// so the timestamp can never describe a repair that is open again. Receiving
// is separate (see `repair_received_time`): a completed repair keeps its
// `completed_at` once received, since that is when the work finished as
// opposed to when the customer collected it.
fn repair_completion_time(status: RepairStatus, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    match status {
        RepairStatus::Completed => Some(now),
        _ => None,
    }
}

fn repair_received_time(status: RepairStatus, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    match status {
        RepairStatus::Received => Some(now),
        _ => None,
    }
}

fn validate_receive_amount(amount: f64, payment_type: Option<PaymentType>) -> Result<(), AppError> {
    if !amount.is_finite() || amount < 0.0 {
        return Err(AppError::BadRequest(
            "a repair payment cannot be negative".to_string(),
        ));
    }
    if !crate::features::invoices::service::is_whole_cents(amount) {
        return Err(AppError::BadRequest(
            "a repair payment can have at most two decimal places".to_string(),
        ));
    }
    if amount > 0.0 && payment_type.is_none() {
        return Err(AppError::BadRequest(
            "a repair payment needs a paymentType".to_string(),
        ));
    }
    Ok(())
}

/// Takes money against a repair's invoice through the normal payment ledger,
/// refusing more than what is still owed.
async fn record_repair_payment(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    amount: f64,
    payment_type: Option<PaymentType>,
    actor: &str,
) -> Result<(), AppError> {
    crate::features::invoices::repository::lock_invoice(tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound("repair invoice not found".into()))?;
    let balance = crate::features::returns::repository::settlement(tx, invoice_id).await?;
    crate::features::invoices::service::validate_payment_amount(
        amount,
        balance.net_total,
        balance.net_gift_card_redeemed,
        balance.net_amount_paid,
    )?;
    let payment = payment_type.expect("validated").as_str();
    crate::features::invoices::repository::insert_payment(
        tx,
        invoice_id,
        None,
        amount,
        Some(payment),
        actor,
    )
    .await?;
    Ok(())
}

/// The one line on a repair invoice; it carries the reason so the customer's
/// document says what was done, and is rewritten if the reason is corrected.
fn repair_line_description(garment: &str, reason: &str) -> String {
    format!("Repair for {garment} — {reason}")
}

/// How a repair invoice names a premade product. A product has no number of
/// its own, so the sale it was bought on identifies it.
fn sold_product_label(product_name: &str, invoice_number: i64) -> String {
    format!("{product_name} (INV-{invoice_number})")
}

fn normalized_reason(reason: &str) -> Result<String, AppError> {
    let reason = reason.trim();

    if reason.is_empty() {
        return Err(AppError::BadRequest("a repair needs a reason".to_string()));
    }

    Ok(reason.to_string())
}

fn validate_charge(charge: f64) -> Result<(), AppError> {
    if charge < 0.0 {
        return Err(AppError::BadRequest(
            "a repair charge cannot be negative".to_string(),
        ));
    }

    Ok(())
}

// Completing a delivery has to say where the garment went, otherwise the stage
// records a move with no destination. Skipping it, or completing a stage that
// needs no delivery, carries no location.
fn validate_delivery_location(
    requires_delivery: bool,
    applicable: bool,
    status: StageStatus,
    location_id: Option<Uuid>,
) -> Result<(), AppError> {
    if requires_delivery && applicable && status == StageStatus::Done && location_id.is_none() {
        return Err(AppError::BadRequest(
            "completing a delivery stage needs a destination location".to_string(),
        ));
    }

    Ok(())
}

// A checklist is worked strictly in order: a stage can only be recorded once
// every earlier applicable stage is done or skipped, and a recorded stage can
// only be reopened once every later applicable stage is pending again —
// otherwise an undo would open a gap in the middle of the checklist.
// Re-recording an earlier stage (done to skipped, new notes) needs no
// successor check: it leaves no gap behind. Stages that don't apply are
// transparent to the chain in both directions, the same way they are for
// start times, as are retired stages nobody recorded (invisible, so they
// can't be required).
//
// `catalog` is expected in checklist order (`list_stage_catalog` already
// returns `ORDER BY sort_order, name`) and `progress` filtered to this order.
fn validate_stage_sequence(
    catalog: &[StageRow],
    progress: &[ProgressRow],
    production_location_id: Option<Uuid>,
    receiving_location_id: Option<Uuid>,
    stage_id: Uuid,
    status: StageStatus,
) -> Result<(), AppError> {
    let target = catalog
        .iter()
        .find(|stage| stage.id == stage_id)
        .ok_or_else(|| AppError::NotFound(format!("order stage {stage_id} not found")))?;

    let is_recorded = |id: Uuid| progress.iter().any(|row| row.stage_id == id);
    let applies = |stage: &StageRow| {
        stage_applies(
            stage.requires_delivery,
            production_location_id,
            receiving_location_id,
        )
    };

    // The visible chain: active stages, plus anything already recorded (a
    // retired stage stays once acted on), plus the target itself so a retired
    // stage can still be judged against its neighbours.
    let chain: Vec<&StageRow> = catalog
        .iter()
        .filter(|stage| stage.is_active || stage.id == stage_id || is_recorded(stage.id))
        .collect();
    let pos = chain
        .iter()
        .position(|stage| stage.id == stage_id)
        .expect("the target is always part of the chain");

    // Recording never opens a gap — the target itself becomes acted on — so
    // a forward write only waits on its predecessors. Reopening does open
    // one, so an undo only waits on its successors. A pending write over a
    // recorded successor (a gap left by older data) is therefore allowed on
    // purpose: it fills the gap back in.
    if status == StageStatus::Pending {
        if let Some(blocker) = chain[pos + 1..]
            .iter()
            .find(|stage| applies(stage) && is_recorded(stage.id))
        {
            return Err(AppError::BadRequest(format!(
                "undo '{}' before reopening '{}'",
                blocker.name, target.name
            )));
        }
    } else if let Some(blocker) = chain[..pos]
        .iter()
        .find(|stage| applies(stage) && !is_recorded(stage.id))
    {
        return Err(AppError::BadRequest(format!(
            "complete '{}' before '{}'",
            blocker.name, target.name
        )));
    }

    Ok(())
}

/// The stages one move records or reopens, in checklist order.
#[derive(Debug, Default, PartialEq, Eq)]
struct StageMove {
    complete: Vec<Uuid>,
    reopen: Vec<Uuid>,
}

// Makes `target` the current stage: every earlier applicable stage still
// pending is completed, and `target` and everything recorded after it is
// reopened. No target means the whole checklist is finished. A stage already
// done or skipped keeps its record, and stages that don't apply are left
// alone, so the result always satisfies `validate_stage_sequence`.
//
// Mirrored by `planStageMove` in the frontend's `order-tracking.ts`, which
// previews the move. `catalog` is expected in checklist order.
fn plan_stage_move(
    catalog: &[StageRow],
    progress: &[ProgressRow],
    production_location_id: Option<Uuid>,
    receiving_location_id: Option<Uuid>,
    target: Option<Uuid>,
) -> Result<StageMove, AppError> {
    let is_recorded = |id: Uuid| progress.iter().any(|row| row.stage_id == id);
    let applies = |stage: &StageRow| {
        stage_applies(
            stage.requires_delivery,
            production_location_id,
            receiving_location_id,
        )
    };

    let target_position = match target {
        None => catalog.len(),
        Some(id) => {
            let position = catalog
                .iter()
                .position(|stage| stage.id == id)
                .ok_or_else(|| AppError::NotFound(format!("order stage {id} not found")))?;
            let stage = &catalog[position];
            // Reopening a retired stage would drop it from the checklist, so
            // it can never be where an order currently is.
            if !stage.is_active {
                return Err(AppError::BadRequest(format!(
                    "'{}' is no longer in use, so an order can't be moved to it",
                    stage.name
                )));
            }
            if !applies(stage) {
                return Err(AppError::BadRequest(format!(
                    "'{}' isn't needed for this order",
                    stage.name
                )));
            }
            position
        }
    };

    let mut plan = StageMove::default();
    for (position, stage) in catalog.iter().enumerate() {
        if !applies(stage) {
            continue;
        }
        if position < target_position {
            if stage.is_active && !is_recorded(stage.id) {
                plan.complete.push(stage.id);
            }
        } else if is_recorded(stage.id) {
            plan.reopen.push(stage.id);
        }
    }
    Ok(plan)
}

fn assemble_order(
    row: OrderRow,
    catalog: &[StageRow],
    progress: &[ProgressRow],
    assignments: &[AssignmentRow],
    repairs: &[RepairRow],
    single_location_materials: &HashMap<Uuid, (Uuid, String)>,
) -> OrderListItem {
    let (production_location_id, production_location, production_location_inferred) =
        effective_production(
            row.production_location_id,
            row.production_location.as_deref(),
            row.material_id,
            single_location_materials,
        );

    let build_progress: Vec<ProgressRow> = progress
        .iter()
        .filter(|entry| entry.order_id == row.id)
        .cloned()
        .collect();
    let build_assignments: Vec<AssignmentRow> = assignments
        .iter()
        .filter(|assignment| assignment.order_id == row.id)
        .cloned()
        .collect();

    let stages = with_assignees(
        with_start_times(
            assemble_stages(
                catalog,
                &build_progress,
                production_location_id,
                row.receiving_location_id,
            ),
            // The invoice's own creation moment, time included — the closest
            // thing to a build start the schema has, since `orders` carries
            // no `created_at`.
            row.invoice_date,
        ),
        &build_assignments,
    );
    let current_stage = current_stage_name(&stages);

    // A repair is tracked by its own record and status, not a second pass
    // through the checklist — one order, one checklist.
    let repairs = repairs
        .iter()
        .filter(|repair| repair.order_id == row.id)
        .map(|repair| OrderRepair {
            id: repair.id,
            invoice_id: repair.invoice_id,
            invoice_number: repair.invoice_number,
            reason: repair.reason.clone(),
            reported_on: repair.reported_on,
            charge: repair.charge,
            invoice_total: repair.invoice_total,
            balance_due: repair.balance_due,
            payment_status: repair.payment_status.clone(),
            status: repair.status.clone(),
            completed_at: repair.completed_at,
            received_at: repair.received_at,
            fixed_measurement_id: repair.fixed_measurement_id,
            notes: repair.notes.clone(),
        })
        .collect();

    OrderListItem {
        id: row.id,
        order_number: row.order_number,
        invoice_id: row.invoice_id,
        invoice_number: row.invoice_number,
        invoice_date: row.invoice_date,
        measurement_id: row.measurement_id,
        customer_id: row.customer_id,
        customer_number: row.customer_number,
        customer_name: row.customer_name,
        customer_mobile: row.customer_mobile,
        material: row.material,
        material_source: row.material_source,
        material_sku: row.material_sku,
        material_amount: row.material_amount,
        price: row.price,
        is_urgent: row.is_urgent,
        urgent_charge: row.urgent_charge,
        status: row.status,
        outcome: row.outcome,
        closure_reason: row.closure_reason,
        closed_at: row.closed_at,
        closed_by: row.closed_by,
        credit_amount: row.credit_amount,
        retained_charge: row.retained_charge,
        restored_material_quantity: row.restored_material_quantity,
        collected_at: row.collected_at,
        ready_at: row.ready_at,
        ready_by: row.ready_by,
        target_date: row.target_date,
        thobe_type: row.thobe_type,
        f_pocket: row.f_pocket,
        s_pocket: row.s_pocket,
        collar: row.collar,
        sleeve: row.sleeve,
        patti: row.patti,
        emd: row.emd,
        more_details: row.more_details,
        design_group: row.design_group,
        sheet_version: row.sheet_version,
        sheet_status: row.sheet_status,
        sheet_printed_at: row.sheet_printed_at,
        sheet_printed_by: row.sheet_printed_by,
        sheet_dismissed_at: row.sheet_dismissed_at,
        sheet_dismissed_by: row.sheet_dismissed_by,
        production_location_id,
        production_location,
        production_location_inferred,
        material_location_id: row.material_location_id,
        material_location: row.material_location,
        receiving_location_id: row.receiving_location_id,
        collection_method: row.collection_method,
        customer_address: row.customer_address,
        receiving_location: row.receiving_location,
        stages,
        current_stage,
        repairs,
        invoice_total_price: row.invoice_total_price,
        invoice_amount_paid: row.invoice_amount_paid,
        invoice_payment_status: row.invoice_payment_status,
        invoice_balance_due: row.invoice_balance_due,
        invoice_gift_card_redeemed: row.invoice_gift_card_redeemed,
        invoice_payment_method: row.invoice_payment_method,
    }
}

async fn single_location_map(
    state: &AppState,
    material_ids: &[Uuid],
) -> Result<HashMap<Uuid, (Uuid, String)>, AppError> {
    Ok(repository::single_stock_locations(state, material_ids)
        .await?
        .into_iter()
        .map(|(material_id, branch_id, branch_name)| (material_id, (branch_id, branch_name)))
        .collect())
}

// The checklist is derived rather than stored, so it takes a handful of small
// reads alongside the order query. Assembling in Rust keeps that logic in pure
// functions the tests below can reach, rather than a lateral join nothing can
// exercise without a database.
async fn assemble(state: &AppState, rows: Vec<OrderRow>) -> Result<Vec<OrderListItem>, AppError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let order_ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let material_ids: Vec<Uuid> = rows.iter().filter_map(|row| row.material_id).collect();
    let catalog = repository::list_stage_catalog(state).await?;
    let progress = repository::list_progress(state, &order_ids).await?;
    let assignments = repository::list_assignments(state, &order_ids).await?;
    let repairs = repository::list_repairs(state, &order_ids).await?;
    let single_location_materials = single_location_map(state, &material_ids).await?;

    Ok(rows
        .into_iter()
        .map(|row| {
            assemble_order(
                row,
                &catalog,
                &progress,
                &assignments,
                &repairs,
                &single_location_materials,
            )
        })
        .collect())
}

async fn load_order(state: &AppState, order_id: Uuid) -> Result<OrderListItem, AppError> {
    let row = repository::get_order(state, order_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;

    Ok(assemble(state, vec![row])
        .await?
        .pop()
        .expect("one row in, one row out"))
}

// Paginated at the row level, then enriched: the checklist/repair queries run
// once per page rather than once per table, and the page's `total`/
// `pageCount` come straight from the filtered-row count `list::fetch_page`
// already computed, unaffected by anything the enrichment pass adds.
pub async fn list_orders(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<OrderListItem>, AppError> {
    let page = repository::list_orders(state, params).await?;
    let data = assemble(state, page.data).await?;

    Ok(list::Page {
        data,
        page: page.page,
        per_page: page.per_page,
        total: page.total,
        page_count: page.page_count,
    })
}

/// One order with everything a standalone detail page needs — the list row's
/// full assembly plus the human-readable invoice number and the measurement
/// snapshot the garment was cut to.
pub(crate) async fn get_order(state: &AppState, order_id: Uuid) -> Result<OrderDetail, AppError> {
    let row = repository::get_order(state, order_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;

    let order = assemble(state, vec![row.clone()])
        .await?
        .pop()
        .expect("one row in, one row out");

    let measurement = customers::repository::get_measurement(state, row.measurement_id)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(format!("measurement {} not found", row.measurement_id))
        })?;

    Ok(OrderDetail {
        order,
        invoice_number: row.invoice_number,
        measurement,
    })
}

/// All production orders for the selected customer on the selected invoice.
/// Keep each garment's own snapshot so documents can group matching diagrams.
pub(crate) async fn order_document_details(
    state: &AppState,
    order_id: Uuid,
) -> Result<Vec<OrderDetail>, AppError> {
    let selected = get_order(state, order_id).await?;
    let rows = repository::customer_invoice_orders(
        state,
        selected.order.invoice_id,
        selected.measurement.customer_id,
    )
    .await?;
    let orders = assemble(state, rows).await?;
    let mut measurements = HashMap::from([(selected.measurement.id, selected.measurement)]);
    let mut details = Vec::with_capacity(orders.len());
    for order in orders {
        if !measurements.contains_key(&order.measurement_id) {
            let measurement = customers::repository::get_measurement(state, order.measurement_id)
                .await?
                .ok_or_else(|| {
                    AppError::NotFound(format!("measurement {} not found", order.measurement_id))
                })?;
            measurements.insert(order.measurement_id, measurement);
        }
        details.push(OrderDetail {
            invoice_number: order.invoice_number,
            measurement: measurements[&order.measurement_id].clone(),
            order,
        });
    }
    Ok(details)
}

/// Records that staff have these sheets on paper. The versions are the ones the
/// sheets were rendered from, so an order edited while its sheet was printing
/// reads as changed rather than printed.
pub async fn record_sheet_prints(
    state: &AppState,
    input: RecordSheetPrintsInput,
    actor: &str,
) -> Result<(), AppError> {
    if input.orders.is_empty() {
        return Err(AppError::BadRequest("no printed orders were given".into()));
    }
    let (numbers, versions): (Vec<i64>, Vec<String>) = input
        .orders
        .into_iter()
        .map(|order| (order.order_number, order.version))
        .unzip();
    repository::record_sheet_prints(state, &numbers, &versions, actor).await?;
    Ok(())
}

/// Records that these orders, changed after they were printed, need no new
/// sheet. All or none: an order that changed again in the meantime refuses the
/// request, so nobody dismisses a change they haven't seen.
pub async fn dismiss_sheet_reprints(
    state: &AppState,
    input: DismissSheetReprintsInput,
    actor: &str,
) -> Result<(), AppError> {
    let orders: BTreeMap<i64, String> = input
        .orders
        .into_iter()
        .map(|order| (order.order_number, order.version))
        .collect();
    if orders.is_empty() {
        return Err(AppError::BadRequest("no orders were given".into()));
    }
    let (numbers, versions): (Vec<i64>, Vec<String>) = orders.into_iter().unzip();
    let mut tx = state.db().begin().await?;
    let recorded = repository::dismiss_sheet_reprints(&mut tx, &numbers, &versions, actor).await?;
    if recorded != numbers.len() as u64 {
        return Err(AppError::Conflict(
            "an order changed again, or was never printed; refresh and try again".into(),
        ));
    }
    tx.commit().await?;
    Ok(())
}

/// Marks an order collected and records the payments taken at that pickup.
/// The invoice's money state is derived from the ledger, so nothing is
/// settled here explicitly: it simply becomes paid once every order on it is
/// collected *and* the payments cover the balance.
///
/// Deliberately not gated on the production checklist: staff hand a garment
/// over when it is ready, so the current stage is shown alongside rather than
/// blocking the counter.
pub async fn collect_order(
    state: &AppState,
    order_id: Uuid,
    payments: &[CreatePaymentInput],
    actor: &str,
) -> Result<OrderListItem, AppError> {
    let order = repository::get_order(state, order_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;
    let invoice_id = order.invoice_id;
    let mut tx = state.db().begin().await?;

    // Match invoice edits and whole-invoice receipts: always lock the invoice
    // before its orders, including pickups that take no payment.
    crate::features::invoices::repository::lock_invoice(&mut tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;
    let locked = repository::lock_order(&mut tx, order_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;

    crate::features::returns::service::ensure_order_active(&mut tx, order_id).await?;
    if locked.status == "collected" {
        return Err(AppError::BadRequest(
            "this order is already collected".to_string(),
        ));
    }

    let invoice_id = locked.invoice_id;
    repository::mark_collected(&mut tx, order_id).await?;

    let amount = crate::features::invoices::service::record_collection_payments(
        &mut tx,
        invoice_id,
        Some(order_id),
        payments,
        actor,
    )
    .await?;

    let invoice_settled = repository::invoice_fully_collected(&mut tx, invoice_id).await?;

    tx.commit().await?;

    tracing::info!(
        order_id = %order_id,
        invoice_id = %invoice_id,
        amount,
        invoice_settled,
        "order collected"
    );

    load_order(state, order_id).await
}

async fn active_order_transaction(
    state: &AppState,
    order_id: Uuid,
) -> Result<sqlx::PgTransaction<'static>, AppError> {
    active_orders_transaction(state, &[order_id]).await
}

/// Locks several orders (and their invoices) for one write. Everything is
/// locked in id order so two staff booking overlapping repairs cannot deadlock.
async fn active_orders_transaction(
    state: &AppState,
    order_ids: &[Uuid],
) -> Result<sqlx::PgTransaction<'static>, AppError> {
    active_garments_transaction(state, order_ids, &[]).await
}

/// `active_orders_transaction`, also locking the sale invoices of any premade
/// products in the same write.
async fn active_garments_transaction(
    state: &AppState,
    order_ids: &[Uuid],
    sale_invoice_ids: &[Uuid],
) -> Result<sqlx::PgTransaction<'static>, AppError> {
    let mut order_ids = order_ids.to_vec();
    order_ids.sort();
    order_ids.dedup();
    let mut invoice_ids = sale_invoice_ids.to_vec();
    for order_id in &order_ids {
        let order = repository::get_order(state, *order_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;
        invoice_ids.push(order.invoice_id);
    }
    invoice_ids.sort();
    invoice_ids.dedup();
    let mut tx = state.db().begin().await?;
    for invoice_id in invoice_ids {
        crate::features::invoices::repository::lock_invoice(&mut tx, invoice_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;
    }
    for order_id in order_ids {
        repository::lock_order(&mut tx, order_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;
        crate::features::returns::service::ensure_order_active(&mut tx, order_id).await?;
    }
    Ok(tx)
}

pub async fn update_order(
    state: &AppState,
    order_id: Uuid,
    input: UpdateOrderInput,
) -> Result<OrderListItem, AppError> {
    let mut tx = active_order_transaction(state, order_id).await?;
    if let Some(location) = input.production_location_id {
        if !crate::features::invoices::repository::is_production_location(&mut tx, location).await?
        {
            return Err(AppError::BadRequest(
                "pick an active location that produces orders".into(),
            ));
        }
    }
    repository::update_order(&mut tx, order_id, input.production_location_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;

    tracing::info!(
        order_id = %order_id,
        production_location_id = ?input.production_location_id,
        "order production location updated"
    );

    tx.commit().await?;

    load_order(state, order_id).await
}

/// Records one checklist entry. `Pending` deletes the entry rather than storing
/// a third state, which is how a stage ticked by mistake is undone.
pub async fn set_stage(
    state: &AppState,
    order_id: Uuid,
    stage_id: Uuid,
    input: SetStageInput,
) -> Result<OrderListItem, AppError> {
    let order = repository::get_order(state, order_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;

    let catalog = repository::list_stage_catalog(state).await?;
    let stage = catalog
        .iter()
        .find(|stage| stage.id == stage_id)
        .ok_or_else(|| AppError::NotFound(format!("order stage {stage_id} not found")))?;

    let single_location_materials =
        single_location_map(state, &order.material_id.into_iter().collect::<Vec<_>>()).await?;
    let (effective_production_id, _, _) = effective_production(
        order.production_location_id,
        order.production_location.as_deref(),
        order.material_id,
        &single_location_materials,
    );

    let mut tx = active_order_transaction(state, order_id).await?;
    let (current_production, current_receiving) =
        super::readiness_repository::locations(&mut tx, order_id).await?;
    let effective_production_id = current_production.or(effective_production_id);
    validate_delivery_location(
        stage.requires_delivery,
        stage_applies(
            stage.requires_delivery,
            effective_production_id,
            current_receiving,
        ),
        input.status,
        input.location_id,
    )?;

    let progress = super::readiness_repository::progress(&mut tx, order_id).await?;
    validate_stage_sequence(
        &catalog,
        &progress,
        effective_production_id,
        current_receiving,
        stage_id,
        input.status,
    )?;

    if input.status == StageStatus::Pending {
        repository::clear_stage(&mut tx, order_id, stage_id).await?;
    } else {
        repository::set_stage(
            &mut tx,
            order_id,
            stage_id,
            input.status.as_str(),
            input.location_id,
            input.notes.as_deref(),
        )
        .await?;
    }

    tx.commit().await?;

    tracing::info!(
        order_id = %order_id,
        stage_id = %stage_id,
        stage = %stage.name,
        status = input.status.as_str(),
        "order stage updated"
    );

    load_order(state, order_id).await
}

/// Moves an order to a stage in one transaction, however many steps away it
/// is: either the whole move is saved or none of it. A delivery passed on the
/// way is recorded as delivered to the invoice's receiving branch, the same
/// destination the one-step buttons send.
pub async fn move_to_stage(
    state: &AppState,
    order_id: Uuid,
    input: MoveToStageInput,
) -> Result<OrderListItem, AppError> {
    let order = repository::get_order(state, order_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;
    let catalog = repository::list_stage_catalog(state).await?;
    let single_location_materials =
        single_location_map(state, &order.material_id.into_iter().collect::<Vec<_>>()).await?;
    let (effective_production_id, _, _) = effective_production(
        order.production_location_id,
        order.production_location.as_deref(),
        order.material_id,
        &single_location_materials,
    );

    let mut tx = active_order_transaction(state, order_id).await?;
    let (current_production, current_receiving) =
        super::readiness_repository::locations(&mut tx, order_id).await?;
    let progress = super::readiness_repository::progress(&mut tx, order_id).await?;
    let plan = plan_stage_move(
        &catalog,
        &progress,
        current_production.or(effective_production_id),
        current_receiving,
        input.stage_id,
    )?;
    if !plan.reopen.is_empty() && !input.reopen {
        return Err(AppError::Conflict(
            "this order is already past that stage; refresh and try again".to_string(),
        ));
    }

    for stage_id in plan.reopen.iter().rev() {
        repository::clear_stage(&mut tx, order_id, *stage_id).await?;
    }
    for stage in catalog.iter().filter(|s| plan.complete.contains(&s.id)) {
        let location_id = current_receiving.filter(|_| stage.requires_delivery);
        repository::set_stage(
            &mut tx,
            order_id,
            stage.id,
            StageStatus::Done.as_str(),
            location_id,
            None,
        )
        .await?;
    }

    tx.commit().await?;

    tracing::info!(
        order_id = %order_id,
        stage_id = ?input.stage_id,
        completed = plan.complete.len(),
        reopened = plan.reopen.len(),
        "order moved to stage"
    );

    load_order(state, order_id).await
}

/// Assigns or clears a stage's assignee, independent of `set_stage` — a stage
/// is assignable whether it's pending, done, or skipped. `assignee_name` is
/// resolved here against the configured user directory rather than
/// trusted from the client, matching how a location's name is always looked
/// up server-side instead of taken from the request.
pub async fn set_assignee(
    state: &AppState,
    order_id: Uuid,
    stage_id: Uuid,
    input: AssignStageInput,
) -> Result<OrderListItem, AppError> {
    repository::get_order(state, order_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;

    let catalog = repository::list_stage_catalog(state).await?;
    let stage = catalog
        .iter()
        .find(|stage| stage.id == stage_id)
        .ok_or_else(|| AppError::NotFound(format!("order stage {stage_id} not found")))?;

    let assignee = match input.assignee_id {
        Some(assignee_id) => Some({
            // Only the stage's own staff list may be assigned; a stage with
            // nobody on it can't be assigned at all. Checked before the
            // directory lookup so a refusal costs no Zitadel call.
            if !repository::is_stage_worker(state, stage_id, &assignee_id).await? {
                return Err(AppError::BadRequest(format!(
                    "user {assignee_id} is not on the staff list for {}",
                    stage.name
                )));
            }
            users::service::list_users(state)
                .await?
                .into_iter()
                .find(|user| user.id == assignee_id)
                .ok_or_else(|| AppError::BadRequest(format!("unknown user {assignee_id}")))?
        }),
        None => None,
    };
    let mut tx = active_order_transaction(state, order_id).await?;
    match assignee {
        Some(user) => {
            repository::set_assignee(&mut tx, order_id, stage_id, &user.id, &user.name).await?;

            tracing::info!(
                order_id = %order_id,
                stage_id = %stage_id,
                assignee_id = %user.id,
                assignee_name = %user.name,
                "order stage assignee set"
            );
        }
        None => {
            repository::clear_assignee(&mut tx, order_id, stage_id).await?;

            tracing::info!(
                order_id = %order_id,
                stage_id = %stage_id,
                "order stage assignee cleared"
            );
        }
    }

    tx.commit().await?;

    load_order(state, order_id).await
}

/// The garment one item of a repair visit is for, resolved from its order or
/// its sale line.
struct RepairSubject {
    order_id: Option<Uuid>,
    product_item_id: Option<Uuid>,
    /// Set for a product only; an order's invoice is found when it is locked.
    sale_invoice_id: Option<Uuid>,
    /// How the repair invoice names it.
    label: String,
    /// Who it can be repaired for. An order is one customer's; a product's
    /// sale may name several, or (a walk-in) nobody.
    customer_ids: Vec<Uuid>,
    branch_id: Option<Uuid>,
    issuing_branch_id: Option<Uuid>,
}

async fn repair_subject(
    state: &AppState,
    item: &CreateRepairItemInput,
) -> Result<RepairSubject, AppError> {
    match (item.order_id, item.product_item_id) {
        (Some(order_id), None) => {
            let order = repository::repair_order_context(state, order_id)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;
            Ok(RepairSubject {
                order_id: Some(order_id),
                product_item_id: None,
                sale_invoice_id: None,
                label: format!("ORD-{}", order.order_number),
                customer_ids: vec![order.customer_id],
                branch_id: order.branch_id,
                issuing_branch_id: order.issuing_branch_id,
            })
        }
        (None, Some(item_id)) => {
            let sold = repository::sold_product(state.db(), item_id)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("sold product {item_id} not found")))?;
            Ok(RepairSubject {
                order_id: None,
                product_item_id: Some(item_id),
                sale_invoice_id: Some(sold.invoice_id),
                label: sold_product_label(&sold.product_name, sold.invoice_number),
                customer_ids: sold.customers.iter().map(|c| c.customer_id).collect(),
                branch_id: sold.branch_id,
                issuing_branch_id: sold.branch_id,
            })
        }
        _ => Err(AppError::BadRequest(
            "each garment in a repair needs either an orderId or a productItemId".to_string(),
        )),
    }
}

/// The one customer a repair visit is billed to. Garments that belong to
/// somebody decide it; a walk-in's product belongs to nobody, so staff name
/// the customer, as they do when a sale has several.
fn repair_customer(subjects: &[RepairSubject], requested: Option<Uuid>) -> Result<Uuid, AppError> {
    let customer_id = requested
        .or_else(|| {
            subjects
                .iter()
                .find_map(|subject| match subject.customer_ids[..] {
                    [only] => Some(only),
                    _ => None,
                })
        })
        .ok_or_else(|| {
            AppError::BadRequest("choose the customer this repair is for".to_string())
        })?;
    if subjects.iter().any(|subject| {
        !subject.customer_ids.is_empty() && !subject.customer_ids.contains(&customer_id)
    }) {
        return Err(AppError::BadRequest(
            "every garment on one repair invoice must belong to the same customer".to_string(),
        ));
    }
    Ok(customer_id)
}

/// Test shorthand for booking one garment in; the API only exposes `create_repairs`.
#[cfg(test)]
pub async fn create_repair(
    state: &AppState,
    order_id: Uuid,
    input: super::types::CreateRepairInput,
    actor: &str,
) -> Result<OrderListItem, AppError> {
    create_repairs(
        state,
        CreateRepairsInput {
            items: vec![CreateRepairItemInput {
                order_id: Some(order_id),
                product_item_id: None,
                reason: input.reason,
                charge: input.charge,
                notes: input.notes,
                measurement: input.measurement,
            }],
            amount_paid: input.amount_paid,
            payment_type: input.payment_type,
            branch_id: None,
            customer_id: None,
        },
        actor,
    )
    .await?;
    load_order(state, order_id).await
}

/// Test shorthands for repairs on an order that go on to check the order.
#[cfg(test)]
pub async fn update_order_repair(
    state: &AppState,
    order_id: Uuid,
    repair_id: Uuid,
    input: UpdateRepairInput,
    actor: &str,
) -> Result<OrderListItem, AppError> {
    update_repair(state, repair_id, input, actor).await?;
    load_order(state, order_id).await
}

#[cfg(test)]
pub async fn receive_order_repair(
    state: &AppState,
    order_id: Uuid,
    repair_id: Uuid,
    payments: &[CreatePaymentInput],
    actor: &str,
) -> Result<OrderListItem, AppError> {
    receive_repair(state, repair_id, payments, actor).await?;
    load_order(state, order_id).await
}

pub async fn list_sold_products(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<super::types::SoldProduct>, AppError> {
    repository::list_sold_products(state, params).await
}

/// Books in everything one customer brought back, on a single invoice with a
/// line per garment. Every garment has to belong to the same customer; each
/// repair is then tracked on its own. A tailored order must be collected
/// already, while a premade product is the customer's from the moment it is
/// sold, so its alterations can be booked at the till.
pub async fn create_repairs(
    state: &AppState,
    input: CreateRepairsInput,
    actor: &str,
) -> Result<CreatedRepairs, AppError> {
    const MAX_GARMENTS: usize = 50;
    if input.items.is_empty() || input.items.len() > MAX_GARMENTS {
        return Err(AppError::BadRequest(format!(
            "a repair visit needs between 1 and {MAX_GARMENTS} garments"
        )));
    }
    validate_receive_amount(input.amount_paid, input.payment_type)?;

    let mut reasons = Vec::with_capacity(input.items.len());
    for item in &input.items {
        if let Some(measurement) = &item.measurement {
            crate::features::customers::types::validate_measurement(measurement)?;
        }
        reasons.push(normalized_reason(&item.reason)?);
        validate_charge(item.charge)?;
    }

    let mut subjects = Vec::with_capacity(input.items.len());
    for item in &input.items {
        subjects.push(repair_subject(state, item).await?);
    }
    let customer_id = repair_customer(&subjects, input.customer_id)?;

    let order_ids: Vec<Uuid> = subjects.iter().filter_map(|s| s.order_id).collect();
    let sale_ids: Vec<Uuid> = subjects.iter().filter_map(|s| s.sale_invoice_id).collect();
    let mut tx = active_garments_transaction(state, &order_ids, &sale_ids).await?;
    // A repair is for a garment the customer already has. Before pickup the
    // order is still in production, and rework belongs to the checklist.
    for order_id in &order_ids {
        let locked = repository::lock_order(&mut tx, *order_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("order {order_id} not found")))?;
        if locked.status != "collected" {
            return Err(AppError::BadRequest(
                "a repair can only be opened once the customer has collected the order".to_string(),
            ));
        }
    }
    // One entry is one piece, so a line can't have more pieces in repair at
    // once than the customer still holds.
    let mut pieces: HashMap<Uuid, i64> = HashMap::new();
    for item_id in subjects.iter().filter_map(|s| s.product_item_id) {
        *pieces.entry(item_id).or_default() += 1;
    }
    for (item_id, count) in pieces {
        let sold = repository::sold_product(&mut *tx, item_id)
            .await?
            .ok_or_else(|| {
                AppError::Conflict(
                    "the sale was edited while booking this repair; choose the product again"
                        .to_string(),
                )
            })?;
        if count > sold.available {
            return Err(AppError::BadRequest(format!(
                "{} has {} left to repair on INV-{}; the rest were returned or are already in repair",
                sold.product_name, sold.available, sold.invoice_number
            )));
        }
    }

    // A repair is always collected in person (pickup), at the branch handling
    // it when staff chose one; otherwise where the first garment was sold.
    if let Some(branch_id) = input.branch_id {
        crate::features::invoices::service::validate_repair_branch(&mut tx, branch_id).await?;
    }
    let lines: Vec<RepairLineInput> = subjects
        .iter()
        .zip(&input.items)
        .zip(&reasons)
        .map(|((subject, item), reason)| RepairLineInput {
            description: repair_line_description(&subject.label, reason),
            charge: item.charge,
        })
        .collect();
    let first = &subjects[0];
    let invoice = crate::features::invoices::service::create_repair_invoice(
        &mut tx,
        state,
        crate::features::invoices::service::RepairInvoiceInput {
            customer_id,
            // A delivered order has no collection branch, so its repair is
            // collected where the order was issued.
            branch_id: input
                .branch_id
                .or(first.branch_id)
                .or(first.issuing_branch_id),
            issuing_branch_id: input.branch_id.or(first.issuing_branch_id),
            lines: &lines,
            actor,
        },
    )
    .await?;
    if input.amount_paid > 0.0 {
        record_repair_payment(
            &mut tx,
            invoice.invoice_id,
            input.amount_paid,
            input.payment_type,
            actor,
        )
        .await?;
    }

    let mut repair_ids = Vec::with_capacity(input.items.len());
    // Garments of one visit sent with the same measurements share one record.
    // Compared as sent: the saved row is rounded, so it may no longer match.
    let mut saved: Vec<(
        &crate::features::customers::types::CreateMeasurementInput,
        Uuid,
    )> = Vec::new();
    for ((item, reason), item_id) in input.items.iter().zip(&reasons).zip(&invoice.item_ids) {
        let repair_id = repository::create_repair(
            &mut tx,
            item.order_id,
            item.product_item_id,
            invoice.invoice_id,
            *item_id,
            reason,
            item.notes.as_deref(),
        )
        .await?;
        if let Some(measurement) = &item.measurement {
            let shared = saved.iter().find(|(earlier, _)| {
                crate::features::customers::types::measurement_values_equal(earlier, measurement)
            });
            match shared {
                Some((_, id)) => {
                    repository::set_repair_fixed_measurement(&mut tx, repair_id, *id).await?
                }
                None => {
                    let id = save_repair_measurement(&mut tx, customer_id, repair_id, measurement)
                        .await?;
                    saved.push((measurement, id));
                }
            }
        }
        repair_ids.push(repair_id);
    }
    tx.commit().await?;

    tracing::info!(
        invoice_id = %invoice.invoice_id,
        garments = repair_ids.len(),
        "repairs opened"
    );

    Ok(CreatedRepairs {
        invoice_id: invoice.invoice_id,
        invoice_number: invoice.invoice_number,
        repair_ids,
    })
}

async fn load_repair(state: &AppState, repair_id: Uuid) -> Result<RepairListItem, AppError> {
    repository::get_repair(state, repair_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("repair {repair_id} not found")))
}

/// Opens a write on one repair: the garment's sale invoice locked first, then
/// the repair. An order that has since been returned refuses it.
async fn repair_transaction(
    state: &AppState,
    repair_id: Uuid,
) -> Result<
    (
        sqlx::PgTransaction<'static>,
        repository::RepairGarment,
        repository::LockedRepair,
    ),
    AppError,
> {
    let not_found = || AppError::NotFound(format!("repair {repair_id} not found"));
    let garment = repository::repair_garment(state, repair_id)
        .await?
        .ok_or_else(not_found)?;
    let mut tx = active_garments_transaction(
        state,
        garment.order_id.as_slice(),
        &[garment.sale_invoice_id],
    )
    .await?;
    let locked = repository::lock_repair(&mut tx, repair_id)
        .await?
        .ok_or_else(not_found)?;
    Ok((tx, garment, locked))
}

pub async fn update_repair(
    state: &AppState,
    repair_id: Uuid,
    input: UpdateRepairInput,
    actor: &str,
) -> Result<RepairListItem, AppError> {
    let reason = input.reason.as_deref().map(normalized_reason).transpose()?;

    if let Some(charge) = input.charge {
        validate_charge(charge)?;
    }

    if input.status == Some(RepairStatus::Received) {
        return Err(AppError::BadRequest(
            "mark a ready repair as collected through its dedicated endpoint".to_string(),
        ));
    }

    let (mut tx, garment, locked) = repair_transaction(state, repair_id).await?;
    if input.status.is_some() && locked.status == RepairStatus::Received.as_str() {
        return Err(AppError::BadRequest(
            "a collected repair cannot change status".to_string(),
        ));
    }

    if locked.status == RepairStatus::Cancelled.as_str()
        && input
            .status
            .is_some_and(|status| status != RepairStatus::Cancelled)
    {
        return Err(AppError::BadRequest(
            "a cancelled repair cannot be reopened; open a new repair instead".to_string(),
        ));
    }
    if locked.status == RepairStatus::Cancelled.as_str()
        && (input.charge.is_some() || reason.is_some())
    {
        return Err(AppError::BadRequest(
            "a cancelled repair cannot be changed".to_string(),
        ));
    }

    let status = input
        .status
        .filter(|status| status.as_str() != locked.status);
    // A repeated ready click keeps the completion timestamp and notification
    // event unchanged, including when two staff act concurrently.
    if status.is_none() && reason.is_none() && input.charge.is_none() && input.notes.is_none() {
        tx.commit().await?;
        return load_repair(state, repair_id).await;
    }
    let completed_at = status.and_then(|status| repair_completion_time(status, Utc::now()));

    // The invoice is the only place the price lives, so a new charge or a
    // corrected reason is written through it.
    let current = repository::repair_charge(&mut tx, locked.invoice_item_id).await?;
    let new_charge = input.charge.unwrap_or(current);
    let new_reason = reason.as_deref().unwrap_or(&locked.reason);
    if (new_charge - current).abs() > 0.004 || new_reason != locked.reason {
        let label = match garment.order_number {
            Some(number) => format!("ORD-{number}"),
            None => sold_product_label(&garment.garment, garment.sale_invoice_number),
        };
        crate::features::invoices::service::reprice_repair_line(
            &mut tx,
            locked.invoice_id,
            locked.invoice_item_id,
            new_charge,
            &repair_line_description(&label, new_reason),
        )
        .await?;
    }
    if status == Some(RepairStatus::Cancelled) {
        crate::features::invoices::service::void_repair_line(
            &mut tx,
            locked.invoice_id,
            locked.invoice_item_id,
            repair_id,
            actor,
        )
        .await?;
    }

    repository::update_repair(
        &mut tx,
        repair_id,
        reason.as_deref(),
        status.map(RepairStatus::as_str),
        input.notes.as_deref(),
        completed_at,
    )
    .await?
    .ok_or_else(|| AppError::NotFound(format!("repair {repair_id} not found")))?;

    if status == Some(RepairStatus::Completed) {
        crate::features::notifications::repository::request_notification(
            &mut tx,
            garment.pickup_invoice_id,
            "repair_ready",
            Some(repair_id),
        )
        .await?;
    }

    tx.commit().await?;

    tracing::info!(
        repair_id = %repair_id,
        status = ?input.status,
        "repair updated"
    );

    load_repair(state, repair_id).await
}

/// Hands a completed repair back to the customer. Only `completed` repairs can
/// be received; anything else is a 400, and an already-`received` repair is
/// refused so a retry cannot record the handover payment twice. Payment is
/// recorded on the repair invoice via the normal invoice ledger.
pub async fn receive_repair(
    state: &AppState,
    repair_id: Uuid,
    payments: &[CreatePaymentInput],
    actor: &str,
) -> Result<RepairListItem, AppError> {
    let (mut tx, _, locked) = repair_transaction(state, repair_id).await?;

    if locked.status == RepairStatus::Received.as_str() {
        return Err(AppError::BadRequest(
            "this repair is already collected".to_string(),
        ));
    }
    if locked.status != RepairStatus::Completed.as_str() {
        return Err(AppError::BadRequest(
            "only a ready repair can be marked as collected".to_string(),
        ));
    }

    // Handover money goes through the repair invoice's own ledger.
    crate::features::invoices::repository::lock_invoice(&mut tx, locked.invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound("repair invoice not found".into()))?;
    let amount = crate::features::invoices::service::record_collection_payments(
        &mut tx,
        locked.invoice_id,
        None,
        payments,
        actor,
    )
    .await?;

    let received_at = repair_received_time(RepairStatus::Received, Utc::now())
        .expect("received status always stamps a time");
    repository::mark_repair_received(&mut tx, repair_id, received_at).await?;
    tx.commit().await?;

    tracing::info!(
        repair_id = %repair_id,
        amount,
        "repair received"
    );

    load_repair(state, repair_id).await
}

/// Records the measurement fix a repair needed, for future orders. Mirrors the
/// invoice create rule: reuse the customer's latest row when the values match,
/// else insert a fresh one — never rewrites the order's own snapshot. The new
/// row's id is stored on the repair, so the receipt and later orders can read
/// what changed.
pub async fn set_repair_measurement(
    state: &AppState,
    repair_id: Uuid,
    measurement: crate::features::customers::types::CreateMeasurementInput,
) -> Result<RepairListItem, AppError> {
    let (mut tx, garment, _) = repair_transaction(state, repair_id).await?;
    let measurement_id =
        save_repair_measurement(&mut tx, garment.customer_id, repair_id, &measurement).await?;
    tx.commit().await?;

    tracing::info!(
        repair_id = %repair_id,
        measurement_id = %measurement_id,
        "repair measurement fix recorded"
    );

    load_repair(state, repair_id).await
}

async fn save_repair_measurement(
    tx: &mut sqlx::PgTransaction<'_>,
    customer_id: Uuid,
    repair_id: Uuid,
    measurement: &crate::features::customers::types::CreateMeasurementInput,
) -> Result<Uuid, AppError> {
    crate::features::customers::types::validate_measurement(measurement)?;
    let measurement_id =
        match crate::features::customers::repository::latest_measurement(tx, customer_id).await? {
            Some((id, ref values))
                if crate::features::customers::types::measurement_values_equal(
                    values,
                    measurement,
                ) =>
            {
                id
            }
            _ => {
                crate::features::customers::repository::insert_measurement(
                    tx,
                    customer_id,
                    measurement,
                )
                .await?
            }
        };
    repository::set_repair_fixed_measurement(tx, repair_id, measurement_id).await?;
    Ok(measurement_id)
}

pub async fn list_all_repairs(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<RepairListItem>, AppError> {
    repository::list_all_repairs(state, params).await
}

#[cfg(test)]
mod tests {
    #[sqlx::test]
    async fn live_repair_completion_on_an_import_records_only_the_new_notification(
        pool: sqlx::PgPool,
    ) {
        async fn event(pool: &sqlx::PgPool, repair: uuid::Uuid) -> uuid::Uuid {
            sqlx::query_scalar("SELECT id FROM notification_requests WHERE repair_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 1")
                .bind(repair)
                .fetch_one(pool)
                .await
                .unwrap()
        }
        let (invoice, orders, _, _) = crate::test_support::invoice(&pool, 1, false).await;
        sqlx::query("DELETE FROM notification_requests WHERE invoice_id=$1")
            .bind(invoice)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE orders SET status='collected',collected_at=now() WHERE id=$1")
            .bind(orders[0])
            .execute(&pool)
            .await
            .unwrap();
        let state = crate::test_support::state(pool.clone(), None, None).await;
        super::create_repair(
            &state,
            orders[0],
            serde_json::from_value(serde_json::json!({"reason":"New live repair","charge":0}))
                .unwrap(),
            "test",
        )
        .await
        .unwrap();
        let repair_id = sqlx::query_scalar("SELECT id FROM order_repairs WHERE order_id=$1")
            .bind(orders[0])
            .fetch_one(&pool)
            .await
            .unwrap();
        let completed =
            || serde_json::from_value(serde_json::json!({"status":"completed"})).unwrap();
        super::update_order_repair(&state, orders[0], repair_id, completed(), "test")
            .await
            .unwrap();
        let first = event(&pool, repair_id).await;
        let requests: Vec<(String, Option<uuid::Uuid>)> =
            sqlx::query_as("SELECT kind,repair_id FROM notification_requests WHERE invoice_id=$1")
                .bind(invoice)
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(requests, vec![("repair_ready".into(), Some(repair_id))]);

        // Repeated ready clicks and incidental edits keep the same request.
        super::update_order_repair(&state, orders[0], repair_id, completed(), "test")
            .await
            .unwrap();
        super::update_order_repair(
            &state,
            orders[0],
            repair_id,
            serde_json::from_value(serde_json::json!({"notes":"Internal follow-up","charge":5}))
                .unwrap(),
            "test",
        )
        .await
        .unwrap();
        assert_eq!(event(&pool, repair_id).await, first);
        super::update_order_repair(
            &state,
            orders[0],
            repair_id,
            serde_json::from_value(serde_json::json!({"status":"open"})).unwrap(),
            "test",
        )
        .await
        .unwrap();
        super::update_order_repair(&state, orders[0], repair_id, completed(), "test")
            .await
            .unwrap();
        assert_ne!(event(&pool, repair_id).await, first);
    }

    #[sqlx::test]
    async fn repeated_repair_ready_keeps_the_completion_and_notification_revision(
        pool: sqlx::PgPool,
    ) {
        let (invoice, orders, _, _) = crate::test_support::invoice(&pool, 1, false).await;
        let repair = crate::test_support::repair(&pool, orders[0], "Rework", 0.0, "open").await;
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let input = || serde_json::from_value(serde_json::json!({"status":"completed"})).unwrap();
        super::update_order_repair(&state, orders[0], repair, input(), "test")
            .await
            .unwrap();
        let before: (chrono::DateTime<chrono::Utc>, i64) = sqlx::query_as("SELECT r.completed_at,i.notification_revision FROM order_repairs r JOIN orders o ON o.id=r.order_id JOIN invoices i ON i.id=o.invoice_id WHERE r.id=$1 AND i.id=$2").bind(repair).bind(invoice).fetch_one(&pool).await.unwrap();
        super::update_order_repair(&state, orders[0], repair, input(), "test")
            .await
            .unwrap();
        let after: (chrono::DateTime<chrono::Utc>, i64) = sqlx::query_as("SELECT r.completed_at,i.notification_revision FROM order_repairs r JOIN orders o ON o.id=r.order_id JOIN invoices i ON i.id=o.invoice_id WHERE r.id=$1 AND i.id=$2").bind(repair).bind(invoice).fetch_one(&pool).await.unwrap();
        assert_eq!(before, after);
    }
    use super::*;

    fn stage(name: &str, sort_order: i32, requires_delivery: bool, is_active: bool) -> StageRow {
        StageRow {
            id: Uuid::from_u128(sort_order as u128),
            name: name.to_string(),
            sort_order,
            requires_delivery,
            is_active,
        }
    }

    fn catalog() -> Vec<StageRow> {
        vec![
            stage("Cutting", 1, false, true),
            stage("Sewing", 2, false, true),
            stage("Finishing", 3, false, true),
            stage("Location delivery", 4, true, true),
        ]
    }

    fn progress(stage_sort_order: i32, status: &str) -> ProgressRow {
        ProgressRow {
            order_id: Uuid::nil(),
            stage_id: Uuid::from_u128(stage_sort_order as u128),
            status: status.to_string(),
            completed_at: Utc::now(),
            location_id: None,
            location: None,
            notes: None,
        }
    }

    fn assignment(stage_sort_order: i32, assignee_id: &str, assignee_name: &str) -> AssignmentRow {
        AssignmentRow {
            order_id: Uuid::nil(),
            stage_id: Uuid::from_u128(stage_sort_order as u128),
            assignee_id: assignee_id.to_string(),
            assignee_name: assignee_name.to_string(),
        }
    }

    fn workshop() -> Uuid {
        Uuid::from_u128(900)
    }

    fn branch() -> Uuid {
        Uuid::from_u128(901)
    }

    fn cotton() -> Uuid {
        Uuid::from_u128(902)
    }

    #[test]
    fn an_ordinary_stage_always_applies() {
        assert!(stage_applies(false, None, None));
        assert!(stage_applies(false, Some(workshop()), Some(workshop())));
    }

    #[test]
    fn a_delivery_stage_applies_only_when_the_locations_differ() {
        assert!(stage_applies(true, Some(workshop()), Some(branch())));
        assert!(!stage_applies(true, Some(workshop()), Some(workshop())));
    }

    #[test]
    fn a_delivery_stage_does_not_apply_until_both_locations_are_known() {
        assert!(!stage_applies(true, None, Some(branch())));
        assert!(!stage_applies(true, Some(workshop()), None));
        assert!(!stage_applies(true, None, None));
    }

    #[test]
    fn an_untouched_order_reports_every_stage_pending() {
        let stages = assemble_stages(&catalog(), &[], Some(workshop()), Some(branch()));

        assert_eq!(stages.len(), 4);
        assert!(stages.iter().all(|entry| entry.status == "pending"));
        assert_eq!(current_stage_name(&stages).as_deref(), Some("Cutting"));
    }

    #[test]
    fn recorded_stages_are_overlaid_onto_the_catalog_in_order() {
        let stages = assemble_stages(
            &catalog(),
            &[progress(1, "done"), progress(2, "done")],
            Some(workshop()),
            Some(branch()),
        );

        let statuses: Vec<&str> = stages.iter().map(|entry| entry.status.as_str()).collect();
        assert_eq!(statuses, ["done", "done", "pending", "pending"]);
        assert_eq!(current_stage_name(&stages).as_deref(), Some("Finishing"));
    }

    #[test]
    fn a_skipped_stage_does_not_hold_up_the_checklist() {
        let stages = assemble_stages(
            &catalog(),
            &[progress(1, "skipped")],
            Some(workshop()),
            Some(branch()),
        );

        assert_eq!(current_stage_name(&stages).as_deref(), Some("Sewing"));
    }

    #[test]
    fn a_delivery_that_does_not_apply_leaves_the_order_finished() {
        // Produced at the same branch the customer collects from, so there is
        // nothing to deliver and the order is done after Finishing.
        let stages = assemble_stages(
            &catalog(),
            &[
                progress(1, "done"),
                progress(2, "done"),
                progress(3, "done"),
            ],
            Some(workshop()),
            Some(workshop()),
        );

        assert!(!stages[3].applicable);
        assert_eq!(current_stage_name(&stages), None);
    }

    #[test]
    fn a_delivery_that_applies_still_holds_the_order_open() {
        let stages = assemble_stages(
            &catalog(),
            &[
                progress(1, "done"),
                progress(2, "done"),
                progress(3, "done"),
            ],
            Some(workshop()),
            Some(branch()),
        );

        assert!(stages[3].applicable);
        assert_eq!(
            current_stage_name(&stages).as_deref(),
            Some("Location delivery")
        );
    }

    #[test]
    fn a_retired_stage_is_dropped_unless_it_was_already_acted_on() {
        let mut catalog = catalog();
        catalog[1].is_active = false;

        let untouched = assemble_stages(&catalog, &[], Some(workshop()), Some(branch()));
        let names: Vec<&str> = untouched.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["Cutting", "Finishing", "Location delivery"]);

        let recorded = assemble_stages(
            &catalog,
            &[progress(2, "done")],
            Some(workshop()),
            Some(branch()),
        );
        let names: Vec<&str> = recorded.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(
            names,
            ["Cutting", "Sewing", "Finishing", "Location delivery"]
        );
    }

    #[test]
    fn a_completed_repair_is_stamped_and_any_other_status_clears_the_stamp() {
        let now = Utc::now();

        assert_eq!(
            repair_completion_time(RepairStatus::Completed, now),
            Some(now)
        );
        for status in [
            RepairStatus::Open,
            RepairStatus::InProgress,
            RepairStatus::Cancelled,
            RepairStatus::Received,
        ] {
            assert_eq!(repair_completion_time(status, now), None, "{status:?}");
        }
    }

    #[test]
    fn a_received_repair_is_stamped_and_any_other_status_clears_it() {
        let now = Utc::now();

        assert_eq!(repair_received_time(RepairStatus::Received, now), Some(now));
        for status in [
            RepairStatus::Open,
            RepairStatus::InProgress,
            RepairStatus::Completed,
            RepairStatus::Cancelled,
        ] {
            assert_eq!(repair_received_time(status, now), None, "{status:?}");
        }
    }

    #[test]
    fn a_repair_handover_accepts_zero_or_a_paid_amount_with_a_method() {
        use crate::features::invoices::types::PaymentType;

        assert!(validate_receive_amount(0.0, None).is_ok());
        assert!(validate_receive_amount(12.5, Some(PaymentType::Cash)).is_ok());

        let missing_method = validate_receive_amount(12.5, None).unwrap_err();
        assert!(matches!(missing_method, AppError::BadRequest(_)));

        let negative = validate_receive_amount(-1.0, None).unwrap_err();
        assert!(matches!(negative, AppError::BadRequest(_)));
    }

    #[test]
    fn normalized_reason_trims_and_rejects_blanks() {
        assert_eq!(
            normalized_reason("  Sleeve too long \n").unwrap(),
            "Sleeve too long"
        );

        for reason in ["", "   ", "\t\n"] {
            let error = normalized_reason(reason).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{reason:?}");
        }
    }

    #[test]
    fn validate_charge_rejects_a_negative_charge() {
        assert!(validate_charge(0.0).is_ok());
        assert!(validate_charge(35.0).is_ok());
        let error = validate_charge(-1.0).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
    }

    #[test]
    fn completing_an_applicable_delivery_requires_a_destination() {
        let error = validate_delivery_location(true, true, StageStatus::Done, None).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));

        assert!(validate_delivery_location(true, true, StageStatus::Done, Some(branch())).is_ok());
    }

    #[test]
    fn a_destination_is_not_required_when_there_is_nothing_to_deliver() {
        // Skipping a delivery, a delivery that doesn't apply, and an ordinary
        // stage all carry no location.
        assert!(validate_delivery_location(true, true, StageStatus::Skipped, None).is_ok());
        assert!(validate_delivery_location(true, false, StageStatus::Done, None).is_ok());
        assert!(validate_delivery_location(false, true, StageStatus::Done, None).is_ok());
    }

    #[test]
    fn an_explicit_assignment_always_wins_over_inference() {
        let mut single_location = HashMap::new();
        single_location.insert(cotton(), (workshop(), "Central Workshop".to_string()));

        let (id, name, inferred) = effective_production(
            Some(branch()),
            Some("Riyadh Main Branch"),
            Some(cotton()),
            &single_location,
        );

        assert_eq!(id, Some(branch()));
        assert_eq!(name.as_deref(), Some("Riyadh Main Branch"));
        assert!(!inferred);
    }

    #[test]
    fn customer_material_never_infers_a_location_from_shop_stock() {
        let stock = [(cotton(), (workshop(), "Workshop".to_string()))].into();
        assert_eq!(
            effective_production(None, None, None, &stock),
            (None, None, false)
        );
        assert_eq!(
            effective_production(Some(branch()), Some("Branch"), None, &stock),
            (Some(branch()), Some("Branch".to_string()), false)
        );
    }

    #[test]
    fn a_material_stocked_at_exactly_one_location_is_inferred() {
        let mut single_location = HashMap::new();
        single_location.insert(cotton(), (workshop(), "Central Workshop".to_string()));

        let (id, name, inferred) =
            effective_production(None, None, Some(cotton()), &single_location);

        assert_eq!(id, Some(workshop()));
        assert_eq!(name.as_deref(), Some("Central Workshop"));
        assert!(inferred);
    }

    #[test]
    fn a_material_split_across_locations_is_left_for_staff_to_assign() {
        // A material stocked at more than one location never enters the map in
        // the first place (repository::single_stock_locations filters it out),
        // so an absent entry is exactly what an ambiguous material looks like.
        let single_location = HashMap::new();

        let (id, name, inferred) =
            effective_production(None, None, Some(cotton()), &single_location);

        assert_eq!(id, None);
        assert_eq!(name, None);
        assert!(!inferred);
    }

    #[test]
    fn only_the_current_stage_gets_a_start_time_when_nothing_is_recorded() {
        let base = Utc::now();

        let stages = with_start_times(
            assemble_stages(&catalog(), &[], Some(workshop()), Some(branch())),
            base,
        );

        assert_eq!(stages[0].started_at, Some(base)); // Cutting: the current stage
        assert_eq!(stages[1].started_at, None);
        assert_eq!(stages[2].started_at, None);
        assert_eq!(stages[3].started_at, None);
    }

    #[test]
    fn each_recorded_stage_starts_when_the_previous_one_finished() {
        let base = Utc::now();
        let cutting_done = base + chrono::Duration::hours(2);
        let sewing_done = cutting_done + chrono::Duration::hours(3);

        let mut cutting = progress(1, "done");
        cutting.completed_at = cutting_done;
        let mut sewing = progress(2, "done");
        sewing.completed_at = sewing_done;

        let stages = with_start_times(
            assemble_stages(
                &catalog(),
                &[cutting, sewing],
                Some(workshop()),
                Some(branch()),
            ),
            base,
        );

        assert_eq!(stages[0].started_at, Some(base));
        assert_eq!(stages[0].completed_at, Some(cutting_done));
        assert_eq!(stages[1].started_at, Some(cutting_done));
        assert_eq!(stages[1].completed_at, Some(sewing_done));
        // Finishing is the current stage: it started when Sewing finished, and
        // nothing further down the list has a start time yet.
        assert_eq!(stages[2].started_at, Some(sewing_done));
        assert_eq!(stages[3].started_at, None);
    }

    #[test]
    fn a_stage_that_does_not_apply_never_gets_a_start_time_and_is_invisible_to_the_chain() {
        let base = Utc::now();
        let progress_rows = [
            progress(1, "done"),
            progress(2, "done"),
            progress(3, "done"),
        ];

        // Produced and collected at the same branch, so Location delivery
        // never applies — it sits last in sort order but must not swallow a
        // start time meant for nothing, nor stop Finishing's from chaining.
        let stages = with_start_times(
            assemble_stages(
                &catalog(),
                &progress_rows,
                Some(workshop()),
                Some(workshop()),
            ),
            base,
        );

        assert!(stages[2].started_at.is_some());
        assert_eq!(stages[3].started_at, None);
    }

    #[test]
    fn an_assigned_stage_carries_its_assignee() {
        let stages = with_assignees(
            assemble_stages(&catalog(), &[], Some(workshop()), Some(branch())),
            &[assignment(1, "mock-user-1", "Ahmed Al-Sayed")],
        );

        assert_eq!(stages[0].assignee_id.as_deref(), Some("mock-user-1"));
        assert_eq!(stages[0].assignee_name.as_deref(), Some("Ahmed Al-Sayed"));
        assert_eq!(stages[1].assignee_id, None);
    }

    #[test]
    fn assignment_is_independent_of_progress() {
        // Sewing is assigned but nobody has touched it yet — it's still the
        // stage the checklist reports as current.
        let stages = with_assignees(
            assemble_stages(
                &catalog(),
                &[progress(1, "done")],
                Some(workshop()),
                Some(branch()),
            ),
            &[assignment(2, "mock-user-2", "Fatima Al-Zahrani")],
        );

        assert_eq!(current_stage_name(&stages).as_deref(), Some("Sewing"));
        assert_eq!(
            stages[1].assignee_name.as_deref(),
            Some("Fatima Al-Zahrani")
        );
    }

    #[test]
    fn an_unassigned_stage_carries_no_assignee() {
        let stages = with_assignees(
            assemble_stages(&catalog(), &[], Some(workshop()), Some(branch())),
            &[],
        );

        assert!(stages.iter().all(|entry| entry.assignee_id.is_none()));
    }

    fn sequence(
        catalog: &[StageRow],
        progress: &[ProgressRow],
        production_location_id: Option<Uuid>,
        receiving_location_id: Option<Uuid>,
        stage_sort_order: i32,
        status: StageStatus,
    ) -> Result<(), AppError> {
        validate_stage_sequence(
            catalog,
            progress,
            production_location_id,
            receiving_location_id,
            Uuid::from_u128(stage_sort_order as u128),
            status,
        )
    }

    #[test]
    fn recording_the_current_stage_is_allowed() {
        assert!(sequence(
            &catalog(),
            &[],
            Some(workshop()),
            Some(branch()),
            1,
            StageStatus::Done
        )
        .is_ok());
    }

    #[test]
    fn recording_ahead_of_a_pending_stage_is_rejected() {
        let error = sequence(
            &catalog(),
            &[],
            Some(workshop()),
            Some(branch()),
            2,
            StageStatus::Done,
        )
        .unwrap_err();

        match error {
            AppError::BadRequest(message) => {
                assert!(message.contains("Cutting"), "{message}");
                assert!(message.contains("Sewing"), "{message}");
            }
            other => panic!("expected a BadRequest, got {other:?}"),
        }
    }

    #[test]
    fn a_skipped_predecessor_satisfies_the_sequence() {
        assert!(sequence(
            &catalog(),
            &[progress(1, "skipped")],
            Some(workshop()),
            Some(branch()),
            2,
            StageStatus::Done,
        )
        .is_ok());
    }

    #[test]
    fn reopening_an_earlier_stage_is_rejected_while_a_later_one_is_recorded() {
        let error = sequence(
            &catalog(),
            &[progress(1, "done"), progress(2, "done")],
            Some(workshop()),
            Some(branch()),
            1,
            StageStatus::Pending,
        )
        .unwrap_err();

        match error {
            AppError::BadRequest(message) => {
                assert!(message.contains("Sewing"), "{message}");
                assert!(message.contains("Cutting"), "{message}");
            }
            other => panic!("expected a BadRequest, got {other:?}"),
        }
    }

    #[test]
    fn reopening_the_last_recorded_stage_is_allowed() {
        assert!(sequence(
            &catalog(),
            &[progress(1, "done"), progress(2, "done")],
            Some(workshop()),
            Some(branch()),
            2,
            StageStatus::Pending,
        )
        .is_ok());
    }

    #[test]
    fn re_recording_an_earlier_stage_leaves_no_gap_so_it_is_allowed() {
        // Overwriting Cutting's entry while Sewing is still recorded changes
        // history but leaves every stage acted on, so unlike an undo it needs
        // no successor check.
        assert!(sequence(
            &catalog(),
            &[progress(1, "done"), progress(2, "done")],
            Some(workshop()),
            Some(branch()),
            1,
            StageStatus::Skipped,
        )
        .is_ok());
    }

    #[test]
    fn re_recording_the_last_recorded_stage_is_allowed() {
        assert!(sequence(
            &catalog(),
            &[progress(1, "done")],
            Some(workshop()),
            Some(branch()),
            1,
            StageStatus::Skipped,
        )
        .is_ok());
    }

    #[test]
    fn a_stage_that_does_not_apply_is_transparent_to_the_sequence() {
        // A delivery stage in the middle of the catalog, produced and
        // collected at the same branch so it never applies — Sewing must not
        // wait on it.
        let mut catalog = catalog();
        catalog.insert(
            1,
            StageRow {
                id: Uuid::from_u128(50),
                name: "Transfer".to_string(),
                sort_order: 1,
                requires_delivery: true,
                is_active: true,
            },
        );

        assert!(sequence(
            &catalog,
            &[progress(1, "done")],
            Some(workshop()),
            Some(workshop()),
            2,
            StageStatus::Done,
        )
        .is_ok());
    }

    #[test]
    fn a_retired_stage_nobody_touched_is_transparent_to_the_sequence() {
        let mut catalog = catalog();
        catalog[1].is_active = false;

        assert!(sequence(
            &catalog,
            &[progress(1, "done")],
            Some(workshop()),
            Some(branch()),
            3,
            StageStatus::Done,
        )
        .is_ok());
    }

    #[test]
    fn reopening_a_stage_nobody_recorded_is_a_noop() {
        // Clearing an absent row deletes nothing; still allowed so undoing
        // stays idempotent.
        assert!(sequence(
            &catalog(),
            &[progress(1, "done")],
            Some(workshop()),
            Some(branch()),
            2,
            StageStatus::Pending,
        )
        .is_ok());
    }

    #[test]
    fn sequencing_an_unknown_stage_is_not_found() {
        let error = sequence(
            &catalog(),
            &[],
            Some(workshop()),
            Some(branch()),
            99,
            StageStatus::Done,
        )
        .unwrap_err();

        assert!(matches!(error, AppError::NotFound(_)));
    }
}

#[cfg(test)]
mod stage_move_tests {
    use super::*;
    use crate::test_support;
    use sqlx::PgPool;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    fn stage(n: u128, requires_delivery: bool, is_active: bool) -> StageRow {
        StageRow {
            id: id(n),
            name: format!("Stage {n}"),
            sort_order: n as i32,
            requires_delivery,
            is_active,
        }
    }

    fn recorded(n: u128, status: &str) -> ProgressRow {
        ProgressRow {
            order_id: id(99),
            stage_id: id(n),
            status: status.into(),
            completed_at: Utc::now(),
            location_id: None,
            location: None,
            notes: None,
        }
    }

    /// 1, 2, 3 (retired), 4 (delivery), 5.
    fn plan(
        progress: &[ProgressRow],
        delivers: bool,
        target: Option<u128>,
    ) -> Result<StageMove, AppError> {
        let catalog = [
            stage(1, false, true),
            stage(2, false, true),
            stage(3, false, false),
            stage(4, true, true),
            stage(5, false, true),
        ];
        let receiving = if delivers { id(51) } else { id(50) };
        plan_stage_move(
            &catalog,
            progress,
            Some(id(50)),
            Some(receiving),
            target.map(id),
        )
    }

    fn moved(complete: &[u128], reopen: &[u128]) -> StageMove {
        StageMove {
            complete: complete.iter().copied().map(id).collect(),
            reopen: reopen.iter().copied().map(id).collect(),
        }
    }

    #[test]
    fn moving_ahead_completes_only_what_is_still_pending() {
        assert_eq!(
            plan(&[recorded(1, "skipped")], true, Some(5)).unwrap(),
            moved(&[2, 4], &[])
        );
        assert_eq!(plan(&[], false, None).unwrap(), moved(&[1, 2, 5], &[]));
    }

    #[test]
    fn moving_back_reopens_the_target_and_everything_after_it() {
        let progress = [
            recorded(1, "done"),
            recorded(2, "skipped"),
            recorded(3, "done"),
            recorded(4, "done"),
        ];
        assert_eq!(
            plan(&progress, true, Some(2)).unwrap(),
            moved(&[], &[2, 3, 4])
        );
    }

    #[test]
    fn staying_put_changes_nothing() {
        assert_eq!(
            plan(&[recorded(1, "done")], true, Some(2)).unwrap(),
            StageMove::default()
        );
    }

    #[test]
    fn a_retired_unneeded_or_unknown_stage_is_refused() {
        assert!(matches!(
            plan(&[recorded(3, "done")], true, Some(3)),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            plan(&[], false, Some(4)),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            plan(&[], true, Some(77)),
            Err(AppError::NotFound(_))
        ));
    }

    #[sqlx::test]
    async fn an_order_moves_several_stages_and_back_in_one_request(db: PgPool) {
        let (_, orders, _, pickup) = test_support::invoice(&db, 1, true).await;
        let state = test_support::state(db.clone(), None, None).await;
        // The fixture adds this stage when pickup is somewhere else.
        let delivery: Uuid =
            sqlx::query_scalar("SELECT id FROM order_stages WHERE name='Test delivery'")
                .fetch_one(&db)
                .await
                .unwrap();
        let last: Uuid = sqlx::query_scalar(
            "INSERT INTO order_stages(name,sort_order) VALUES('Test last',901) RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let first = repository::list_stage_catalog(&state).await.unwrap()[0].id;
        let go = |stage_id, reopen| {
            move_to_stage(&state, orders[0], MoveToStageInput { stage_id, reopen })
        };

        let ahead = go(Some(last), false).await.unwrap();
        assert_eq!(ahead.current_stage.as_deref(), Some("Test last"));
        let delivered = ahead
            .stages
            .iter()
            .find(|entry| entry.stage_id == delivery)
            .unwrap();
        assert_eq!(delivered.status, "done");
        assert_eq!(delivered.location_id, Some(pickup));

        assert!(go(None, false).await.unwrap().current_stage.is_none());

        // Going back is refused, and changes nothing, unless it's asked for.
        let refused = go(Some(first), false).await.unwrap_err();
        assert!(matches!(refused, AppError::Conflict(_)), "{refused:?}");
        let recorded: i64 = sqlx::query_scalar("SELECT count(*) FROM order_stage_progress")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(recorded as usize, ahead.stages.len());

        let back = go(Some(first), true).await.unwrap();
        assert!(back.stages.iter().all(|entry| entry.status == "pending"));
    }
}

#[cfg(test)]
mod repair_collection_tests {
    use super::*;
    use crate::test_support;
    use serde_json::{from_value, json};

    #[sqlx::test]
    async fn a_pickup_can_be_paid_with_several_methods(pool: PgPool) {
        let (invoice, garments, _, _) = test_support::invoice(&pool, 2, false).await;
        let state = test_support::state(pool.clone(), None, None).await;

        // Each part fits the balance of 200, but together they don't. Nothing
        // is kept: neither the money nor the collection.
        let over = test_support::paid(&[(150.0, PaymentType::Cash), (50.01, PaymentType::Card)]);
        assert!(matches!(
            collect_order(&state, garments[0], &over, "cashier").await,
            Err(AppError::BadRequest(_))
        ));
        let detail = crate::features::invoices::service::get_invoice(&state, invoice)
            .await
            .unwrap();
        assert!(detail.payments.is_empty());

        let split = test_support::paid(&[(30.1, PaymentType::Cash), (20.2, PaymentType::Benefit)]);
        let order = collect_order(&state, garments[0], &split, "cashier")
            .await
            .unwrap();
        assert_eq!(order.status, "collected");
        assert_eq!(order.invoice_balance_due, 149.7);
        let detail = crate::features::invoices::service::get_invoice(&state, invoice)
            .await
            .unwrap();
        let taken: Vec<_> = detail
            .payments
            .iter()
            .map(|p| (p.amount, p.payment_type.as_deref(), p.order_id))
            .collect();
        assert_eq!(
            taken,
            [
                (30.1, Some("cash"), Some(garments[0])),
                (20.2, Some("benefit"), Some(garments[0])),
            ]
        );
    }

    #[test]
    fn the_old_single_payment_body_is_refused_rather_than_ignored() {
        let old = json!({ "amount": 10.0, "paymentType": "cash" });
        assert!(from_value::<super::super::types::CollectOrderInput>(old.clone()).is_err());
        assert!(from_value::<super::super::types::ReceiveRepairInput>(old).is_err());
    }

    #[sqlx::test]
    async fn order_and_invoice_collection_payments_record_the_staff_taking_payment(pool: PgPool) {
        let (invoice, garment_ids, _, _) = test_support::invoice(&pool, 2, false).await;
        sqlx::query(
            "INSERT INTO invoice_payments(invoice_id,amount,payment_type) VALUES($1,10,'cash')",
        )
        .bind(invoice)
        .execute(&pool)
        .await
        .unwrap();
        let state = test_support::state(pool.clone(), None, None).await;
        collect_order(
            &state,
            garment_ids[0],
            &test_support::paid(&[(40.0, PaymentType::Cash)]),
            "pickup-cashier",
        )
        .await
        .unwrap();
        crate::features::invoices::service::collect_invoice(
            &state,
            invoice,
            &test_support::paid(&[(150.0, PaymentType::Card)]),
            "invoice-cashier",
        )
        .await
        .unwrap();
        let detail = crate::features::invoices::service::get_invoice(&state, invoice)
            .await
            .unwrap();
        assert_eq!(detail.payments.len(), 3);
        assert!(detail.payments[0].recorded_by.is_none());
        assert_eq!(
            detail.payments[1].recorded_by.as_deref(),
            Some("pickup-cashier")
        );
        assert_eq!(detail.payments[1].order_id, Some(garment_ids[0]));
        assert_eq!(
            detail.payments[2].recorded_by.as_deref(),
            Some("invoice-cashier")
        );
        assert_eq!(detail.payments[2].amount, 150.0);
        assert_eq!(detail.totals.total, 200.0);
        assert_eq!(detail.totals.balance_due, 0.0);
    }

    use sqlx::PgPool;

    #[sqlx::test]
    async fn order_mutations_and_adjustments_work_with_a_single_pool_connection(db: PgPool) {
        use crate::features::{invoices, returns};
        use serde_json::{from_value, json};

        let (invoice_id, orders, production, _) = test_support::invoice(&db, 2, false).await;
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(std::time::Duration::from_secs(2))
            .connect_with((*db.connect_options()).clone())
            .await
            .unwrap();
        let state = test_support::state(pool.clone(), None, None).await;
        let order_id = orders[0];
        let stage_id = repository::list_stage_catalog(&state).await.unwrap()[0].id;

        update_order(
            &state,
            order_id,
            from_value(json!({"productionLocationId": production})).unwrap(),
        )
        .await
        .unwrap();
        set_stage(
            &state,
            order_id,
            stage_id,
            from_value(json!({"status": "done"})).unwrap(),
        )
        .await
        .unwrap();
        set_assignee(&state, order_id, stage_id, AssignStageInput::default())
            .await
            .unwrap();
        // Nobody is on this stage's staff list, so naming anyone is refused.
        let refused = set_assignee(
            &state,
            order_id,
            stage_id,
            AssignStageInput {
                assignee_id: Some("not-staff".into()),
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(refused, AppError::BadRequest(_)), "{refused:?}");

        invoices::service::record_payment(
            &state,
            invoice_id,
            invoices::types::RecordPaymentInput {
                request_id: Uuid::new_v4(),
                amount: 20.0,
                payment_type: PaymentType::Cash,
                order_id: None,
            },
            "staff",
        )
        .await
        .unwrap();
        collect_order(&state, order_id, &[], "staff").await.unwrap();
        // A repair is for a garment the customer already has.
        let updated = create_repair(&state, order_id, from_value(json!({
                "reason": "Fit adjustment", "measurement": {"date": "2026-10-24", "type": "body", "fit": "medium", "chest": 50}
        })).unwrap(), "test").await.unwrap();
        let repair_id = updated.repairs[0].id;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({"status": "completed"})).unwrap(),
            "test",
        )
        .await
        .unwrap();
        set_repair_measurement(
            &state,
            repair_id,
            from_value(json!({
                "date": "2026-10-24", "type": "body", "fit": "medium", "chest": 52
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        receive_order_repair(&state, order_id, repair_id, &[], "test")
            .await
            .unwrap();
        returns::service::create_return(
            &state,
            invoice_id,
            from_value(json!({
                "requestId": Uuid::new_v4(), "reason": "Return collected garment",
                "lines": [{"lineId": order_id, "quantity": 1, "restock": false}]
            }))
            .unwrap(),
            "staff",
        )
        .await
        .unwrap();
        returns::service::cancellation_context(&state, orders[1])
            .await
            .unwrap();
        returns::service::cancel_order(
            &state,
            orders[1],
            from_value(json!({
                "requestId": Uuid::new_v4(), "reason": "Cancel remaining garment",
                "refund": {"timing": "later"}
            }))
            .unwrap(),
            "staff",
        )
        .await
        .unwrap();
        returns::service::create_refund(
            &state,
            invoice_id,
            from_value(json!({
                "requestId": Uuid::new_v4(), "reason": "Settle deferred refund", "amount": 20,
                "paymentType": "cash"
            }))
            .unwrap(),
            "staff",
        )
        .await
        .unwrap();
        let context = returns::service::context(&state, invoice_id).await.unwrap();
        assert_eq!(context.settlement.amount_credited, 200.0);
        assert_eq!(context.settlement.cash_refunded, 20.0);
        assert_eq!(context.settlement.balance_due, 0.0);
        assert_eq!(context.settlement.refund_due, 0.0);
        pool.close().await;
    }

    #[sqlx::test]
    async fn repairs_are_refused_until_the_order_is_collected(db: PgPool) {
        let (_, orders, _, _) = test_support::invoice(&db, 1, false).await;
        let state = test_support::state(db.clone(), None, None).await;
        let input = || from_value(json!({ "reason": "Fit adjustment", "charge": 0.0 })).unwrap();
        assert!(matches!(
            create_repair(&state, orders[0], input(), "test").await,
            Err(AppError::BadRequest(_))
        ));
        test_support::collect(&db, orders[0]).await;
        create_repair(&state, orders[0], input(), "test")
            .await
            .unwrap();
    }

    #[sqlx::test]
    async fn collected_repairs_keep_their_status_and_original_payment(db: PgPool) {
        let (invoice_id, orders, _, _) = test_support::invoice(&db, 1, false).await;
        let order_id = orders[0];
        // Create a repair invoice + repair record in the new model, then mark received with a payment.
        let state = test_support::state(db.clone(), None, None).await;
        test_support::collect(&db, order_id).await;
        let repair = create_repair(
            &state,
            order_id,
            from_value(json!({
                "reason": "Fit adjustment",
                "charge": 3.5
            }))
            .unwrap(),
            "test",
        )
        .await
        .unwrap();
        let repair_id = repair.repairs[0].id;
        let repair_inv_id = repair.repairs[0].invoice_id;
        // Mark completed then received with payment 3.5 via invoice ledger
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "completed" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        receive_order_repair(
            &state,
            order_id,
            repair_id,
            &test_support::paid(&[(3.5, PaymentType::Cash)]),
            "test",
        )
        .await
        .unwrap();
        let original: (DateTime<Utc>, DateTime<Utc>) =
            sqlx::query_as("SELECT completed_at, received_at FROM order_repairs WHERE id=$1")
                .bind(repair_id)
                .fetch_one(&db)
                .await
                .unwrap();
        for status in [
            RepairStatus::Open,
            RepairStatus::InProgress,
            RepairStatus::Completed,
            RepairStatus::Cancelled,
        ] {
            let input = UpdateRepairInput {
                status: Some(status),
                ..Default::default()
            };
            assert!(matches!(
                update_order_repair(&state, order_id, repair_id, input, "test").await,
                Err(AppError::BadRequest(_))
            ));
        }
        let metadata = UpdateRepairInput {
            notes: Some("Customer collected the garment".into()),
            ..Default::default()
        };
        update_order_repair(&state, order_id, repair_id, metadata, "test")
            .await
            .unwrap();
        assert!(matches!(
            receive_order_repair(
                &state,
                order_id,
                repair_id,
                &test_support::paid(&[(5.0, PaymentType::Card)]),
                "test"
            )
            .await,
            Err(AppError::BadRequest(_))
        ));
        let saved: (String, DateTime<Utc>, DateTime<Utc>, String) = sqlx::query_as(
            "SELECT status, completed_at, received_at, COALESCE(notes,'') FROM order_repairs WHERE id=$1",
        )
        .bind(repair_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(saved.0, "received");
        assert_eq!((saved.1, saved.2), original);
        assert_eq!(saved.3, "Customer collected the garment");
        // sanity: repair invoice has the payment recorded
        let paid: Option<f64> = sqlx::query_scalar(
            "SELECT SUM(amount)::float8 FROM invoice_payments WHERE invoice_id=$1",
        )
        .bind(repair_inv_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(paid.unwrap_or(0.0), 3.5);
        let _ = invoice_id; // used for clarity above
    }
}

#[cfg(test)]
mod production_location_tests {
    use super::*;
    #[sqlx::test]
    async fn stock_only_locations_are_not_inferred_or_accepted_as_production(db: sqlx::PgPool) {
        let (_, orders, production, _) = crate::test_support::invoice(&db, 1, false).await;
        let warehouse: Uuid = sqlx::query_scalar("INSERT INTO branch(name,receives_orders,holds_stock,produces_orders) VALUES('Warehouse only',false,true,false) RETURNING id").fetch_one(&db).await.unwrap();
        let material: Uuid =
            sqlx::query_scalar("INSERT INTO materials(name) VALUES('Stock fabric') RETURNING id")
                .fetch_one(&db)
                .await
                .unwrap();
        sqlx::query("INSERT INTO material_stock(material_id,branch_id,quantity) VALUES($1,$2,10)")
            .bind(material)
            .bind(warehouse)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("UPDATE orders SET material_source='shop',customer_material_description=NULL,material_id=$2,material_stock_branch_id=$3,production_branch_id=NULL WHERE id=$1").bind(orders[0]).bind(material).bind(warehouse).execute(&db).await.unwrap();
        let state = crate::test_support::state(db.clone(), None, None).await;
        let order = get_order(&state, orders[0]).await.unwrap().order;
        assert!(order.production_location_id.is_none());
        assert!(!order.production_location_inferred);
        let input =
            serde_json::from_value(serde_json::json!({"productionLocationId":warehouse})).unwrap();
        assert!(matches!(
            update_order(&state, orders[0], input).await,
            Err(AppError::BadRequest(_))
        ));
        let input =
            serde_json::from_value(serde_json::json!({"productionLocationId":production})).unwrap();
        let order = update_order(&state, orders[0], input).await.unwrap();
        assert_eq!(order.production_location_id, Some(production));
        assert_eq!(order.material_location_id, Some(warehouse));
    }
}

#[cfg(test)]
mod repair_invoice_tests {
    use super::*;
    use crate::test_support;
    use serde_json::{from_value, json};
    use sqlx::PgPool;

    async fn open_repair(db: &PgPool, charge: f64) -> (AppState, Uuid, Uuid, OrderRepair) {
        let (_, orders, _, _) = test_support::invoice(db, 1, false).await;
        let state = test_support::state(db.clone(), None, None).await;
        test_support::collect(db, orders[0]).await;
        let order = create_repair(
            &state,
            orders[0],
            from_value(json!({ "reason": "Shorten sleeves", "charge": charge })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        let repair = order.repairs[0].clone();
        (state, orders[0], repair.id, repair)
    }

    async fn status(db: &PgPool, invoice: Uuid) -> (f64, f64, String) {
        sqlx::query_as(
            "SELECT net_total::float8, balance_due::float8, payment_status FROM invoice_balances WHERE invoice_id=$1",
        )
        .bind(invoice)
        .fetch_one(db)
        .await
        .unwrap()
    }

    #[sqlx::test]
    async fn a_free_repair_still_gets_an_invoice_and_a_notification_request(db: PgPool) {
        let (_, _, _, repair) = open_repair(&db, 0.0).await;
        assert_eq!(repair.invoice_total, 0.0);
        assert_eq!(repair.payment_status, "paid");
        let queued: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM notification_requests WHERE invoice_id=$1 AND kind='invoice'",
        )
        .bind(repair.invoice_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(queued, 1);
    }

    #[sqlx::test]
    async fn a_payment_can_be_taken_when_the_repair_is_booked_in(db: PgPool) {
        let (_, orders, _, _) = test_support::invoice(&db, 1, false).await;
        let state = test_support::state(db.clone(), None, None).await;
        test_support::collect(&db, orders[0]).await;
        let order = create_repair(
            &state,
            orders[0],
            from_value(json!({
                "reason": "Shorten sleeves", "charge": 11.0,
                "amountPaid": 4.0, "paymentType": "cash"
            }))
            .unwrap(),
            "test",
        )
        .await
        .unwrap();
        let repair = &order.repairs[0];
        assert_eq!(
            (repair.balance_due, repair.payment_status.as_str()),
            (7.0, "partial")
        );
        // Paying more than the charge, or without a method, books nothing.
        for body in [
            json!({ "reason": "Hem", "charge": 5.0, "amountPaid": 6.0, "paymentType": "cash" }),
            json!({ "reason": "Hem", "charge": 5.0, "amountPaid": 2.0 }),
        ] {
            assert!(matches!(
                create_repair(&state, orders[0], from_value(body).unwrap(), "test").await,
                Err(AppError::BadRequest(_))
            ));
        }
        let repairs: i64 = sqlx::query_scalar("SELECT count(*) FROM order_repairs")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(repairs, 1);
    }

    #[sqlx::test]
    async fn a_charged_repair_invoice_carries_the_charge_and_extracts_vat(db: PgPool) {
        let (_, _, _, repair) = open_repair(&db, 11.0).await;
        assert_eq!(repair.charge, 11.0);
        assert_eq!(repair.invoice_total, 11.0);
        assert_eq!(repair.balance_due, 11.0);
        let (kind, taxable, vat): (String, f64, f64) = sqlx::query_as(
            "SELECT kind, taxable_amount::float8, vat_amount::float8 FROM invoices WHERE id=$1",
        )
        .bind(repair.invoice_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(kind, "repair");
        assert_eq!(taxable, 10.0);
        assert_eq!(vat, 1.0);
    }

    #[sqlx::test]
    async fn repricing_follows_the_invoice_until_money_is_taken(db: PgPool) {
        let (state, order_id, repair_id, repair) = open_repair(&db, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "charge": 22.0 })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        assert_eq!(status(&db, repair.invoice_id).await.0, 22.0);
        let line: f64 = sqlx::query_scalar(
            "SELECT line_total::float8 FROM invoice_items WHERE invoice_id=$1 AND kind='repair'",
        )
        .bind(repair.invoice_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(line, 22.0);

        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "completed" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        receive_order_repair(
            &state,
            order_id,
            repair_id,
            &test_support::paid(&[(5.0, PaymentType::Cash)]),
            "test",
        )
        .await
        .unwrap();
        // Raising the price after a payment is fine; dropping it below what
        // was paid is not.
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "charge": 30.0 })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        assert_eq!(status(&db, repair.invoice_id).await.0, 30.0);
        let below = update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "charge": 3.0 })).unwrap(),
            "test",
        )
        .await;
        assert!(matches!(below, Err(AppError::BadRequest(_))));
    }

    #[sqlx::test]
    async fn a_fully_paid_repair_invoice_cannot_be_repriced(db: PgPool) {
        let (state, order_id, repair_id, repair) = open_repair(&db, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "completed" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        receive_order_repair(
            &state,
            order_id,
            repair_id,
            &test_support::paid(&[(11.0, PaymentType::Cash)]),
            "test",
        )
        .await
        .unwrap();
        let raised = update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "charge": 22.0 })).unwrap(),
            "test",
        )
        .await;
        assert!(matches!(raised, Err(AppError::BadRequest(_))));
        assert_eq!(status(&db, repair.invoice_id).await.0, 11.0);
    }

    #[sqlx::test]
    async fn a_paid_repair_still_accepts_a_reason_only_correction(db: PgPool) {
        let (state, order_id, repair_id, repair) = open_repair(&db, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "completed" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        receive_order_repair(
            &state,
            order_id,
            repair_id,
            &test_support::paid(&[(11.0, PaymentType::Cash)]),
            "test",
        )
        .await
        .unwrap();
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "reason": "Shortened sleeves" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        assert_eq!(status(&db, repair.invoice_id).await.0, 11.0);
    }

    #[test]
    fn payments_finer_than_a_cent_are_rejected() {
        assert!(validate_receive_amount(1.0, Some(PaymentType::Cash)).is_ok());
        assert!(validate_receive_amount(10.55, Some(PaymentType::Cash)).is_ok());
        assert!(validate_receive_amount(1.005, Some(PaymentType::Cash)).is_err());
    }

    #[sqlx::test]
    async fn a_cancelled_repair_shows_in_the_returns_history(db: PgPool) {
        let (state, order_id, repair_id, repair) = open_repair(&db, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "cancelled" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        let mut tx = db.begin().await.unwrap();
        let history = crate::features::returns::repository::history(&mut tx, repair.invoice_id)
            .await
            .unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].lines.0.len(), 1);
        assert_eq!(history[0].lines.0[0].amount, 11.0);
    }

    async fn two_garments(db: &PgPool) -> (AppState, [Uuid; 2]) {
        let (_, orders, _, _) = test_support::invoice(db, 2, false).await;
        let state = test_support::state(db.clone(), None, None).await;
        for order in &orders {
            test_support::collect(db, *order).await;
        }
        (state, [orders[0], orders[1]])
    }

    #[sqlx::test]
    async fn repairs_and_sales_are_numbered_separately_without_gaps(db: PgPool) {
        let (state, orders) = two_garments(&db).await;
        let sale_before: i64 =
            sqlx::query_scalar("SELECT last_number FROM invoice_number_counters WHERE kind='sale'")
                .fetch_one(&db)
                .await
                .unwrap();
        // A rolled-back insert gives its number back.
        let mut tx = db.begin().await.unwrap();
        sqlx::query("INSERT INTO invoices(kind, total_price, created_by, vat_rate, taxable_amount, vat_amount) VALUES('repair', 0, 'x', 0, 0, 0)")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        let mut numbers = Vec::new();
        for order in orders {
            let created = create_repairs(
                &state,
                from_value(json!({ "items": [{ "orderId": order, "reason": "Hem" }] })).unwrap(),
                "test",
            )
            .await
            .unwrap();
            numbers.push(created.invoice_number);
        }
        assert_eq!(numbers, vec![1, 2]);
        let sale_after: i64 =
            sqlx::query_scalar("SELECT last_number FROM invoice_number_counters WHERE kind='sale'")
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(sale_before, sale_after);
    }

    #[sqlx::test]
    async fn several_garments_share_one_invoice_with_a_line_each(db: PgPool) {
        let (state, orders) = two_garments(&db).await;
        let created = create_repairs(
            &state,
            from_value(json!({
                "items": [
                    { "orderId": orders[0], "reason": "Shorten sleeves", "charge": 11.0 },
                    { "orderId": orders[1], "reason": "Take in waist", "charge": 22.0 }
                ],
                "amountPaid": 10.0, "paymentType": "cash"
            }))
            .unwrap(),
            "test",
        )
        .await
        .unwrap();
        assert_eq!(created.repair_ids.len(), 2);
        let (invoices, lines, total, paid): (i64, i64, f64, f64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM invoices WHERE kind='repair'),
                    (SELECT count(*) FROM invoice_items WHERE invoice_id=$1 AND kind='repair'),
                    total_price::float8, amount_paid::float8
             FROM invoices JOIN invoice_balances b ON b.invoice_id=id WHERE id=$1",
        )
        .bind(created.invoice_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!((invoices, lines, total, paid), (1, 2, 33.0, 10.0));
        // Each repair keeps its own line price but shares the invoice balance.
        let one = &load_order(&state, orders[0]).await.unwrap().repairs[0];
        let two = &load_order(&state, orders[1]).await.unwrap().repairs[0];
        assert_eq!((one.charge, two.charge), (11.0, 22.0));
        assert_eq!((one.invoice_total, one.balance_due), (33.0, 23.0));
        assert_eq!(one.invoice_id, two.invoice_id);
        let queued: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM notification_requests WHERE invoice_id=$1 AND kind='invoice'",
        )
        .bind(created.invoice_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(queued, 1);
    }

    #[sqlx::test]
    async fn a_repair_is_invoiced_at_the_branch_handling_it(db: PgPool) {
        let (_, orders, _, _) = test_support::invoice(&db, 1, false).await;
        let state = test_support::state(db.clone(), None, None).await;
        test_support::collect(&db, orders[0]).await;
        let repair_branch: Uuid =
            sqlx::query_scalar("INSERT INTO branch(name) VALUES('Repair desk') RETURNING id")
                .fetch_one(&db)
                .await
                .unwrap();
        let retired: Uuid = sqlx::query_scalar(
            "INSERT INTO branch(name,is_active) VALUES('Closed shop',false) RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let stock_only: Uuid = sqlx::query_scalar(
            "INSERT INTO branch(name,receives_orders) VALUES('Back store',false) RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let body = |branch: Uuid| {
            from_value(json!({
                "items": [{ "orderId": orders[0], "reason": "Hem", "charge": 5.0 }],
                "branchId": branch
            }))
            .unwrap()
        };

        for branch in [retired, stock_only] {
            assert!(matches!(
                create_repairs(&state, body(branch), "test").await,
                Err(AppError::BadRequest(_))
            ));
        }

        let created = create_repairs(&state, body(repair_branch), "test")
            .await
            .unwrap();
        let (branch, issuing, issuing_name, method): (Uuid, Uuid, String, String) = sqlx::query_as(
            "SELECT branch_id, issuing_branch_id, issuing_branch_name, collection_method
                 FROM invoices WHERE id=$1",
        )
        .bind(created.invoice_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!((branch, issuing), (repair_branch, repair_branch));
        assert_eq!(issuing_name, "Repair desk");
        assert_eq!(method, "pickup");
    }

    #[sqlx::test]
    async fn a_delivered_order_is_repaired_for_pickup_where_it_was_issued(db: PgPool) {
        let (_, orders, _, _) = test_support::invoice(&db, 1, false).await;
        let state = test_support::state(db.clone(), None, None).await;
        test_support::collect(&db, orders[0]).await;
        let issuer: Uuid = sqlx::query_scalar(
            "UPDATE invoices SET collection_method='delivery', branch_id=NULL,
                 issuing_branch_id=(SELECT id FROM branch LIMIT 1)
             WHERE id=(SELECT invoice_id FROM orders WHERE id=$1)
             RETURNING issuing_branch_id",
        )
        .bind(orders[0])
        .fetch_one(&db)
        .await
        .unwrap();

        let created = create_repairs(
            &state,
            from_value(json!({ "items": [{ "orderId": orders[0], "reason": "Hem" }] })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        let (branch, method): (Option<Uuid>, String) =
            sqlx::query_as("SELECT branch_id, collection_method FROM invoices WHERE id=$1")
                .bind(created.invoice_id)
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(method, "pickup");
        assert_eq!(branch, Some(issuer));
    }

    #[sqlx::test]
    async fn one_garment_can_be_repriced_or_cancelled_without_touching_the_others(db: PgPool) {
        let (state, orders) = two_garments(&db).await;
        let created = create_repairs(
            &state,
            from_value(json!({ "items": [
                { "orderId": orders[0], "reason": "Shorten sleeves", "charge": 11.0 },
                { "orderId": orders[1], "reason": "Take in waist", "charge": 22.0 }
            ] }))
            .unwrap(),
            "test",
        )
        .await
        .unwrap();
        update_order_repair(
            &state,
            orders[1],
            created.repair_ids[1],
            from_value(json!({ "charge": 30.0 })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        assert_eq!(status(&db, created.invoice_id).await.0, 41.0);
        update_order_repair(
            &state,
            orders[0],
            created.repair_ids[0],
            from_value(json!({ "status": "cancelled" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        // Only the cancelled garment's 11 comes off; the other is still owed.
        assert_eq!(status(&db, created.invoice_id).await.0, 30.0);
        let second = &load_order(&state, orders[1]).await.unwrap().repairs[0];
        assert_eq!((second.charge, second.balance_due), (30.0, 30.0));
    }

    #[sqlx::test]
    async fn garments_from_different_customers_or_uncollected_orders_are_refused(db: PgPool) {
        let (state, orders) = two_garments(&db).await;
        let body = || {
            from_value(json!({ "items": [
                { "orderId": orders[0], "reason": "Hem" },
                { "orderId": orders[1], "reason": "Hem" }
            ] }))
            .unwrap()
        };

        // The second garment belongs to somebody else.
        let customer: Uuid = sqlx::query_scalar(
            "INSERT INTO customers(name, mobile_no) VALUES('Other Customer', '39990000') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let measurement: Uuid = sqlx::query_scalar(
            "INSERT INTO measurements(customer_id, measurement_date) VALUES($1, CURRENT_DATE) RETURNING id",
        )
        .bind(customer)
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query("UPDATE orders SET measurement_id=$1 WHERE id=$2")
            .bind(measurement)
            .bind(orders[1])
            .execute(&db)
            .await
            .unwrap();
        assert!(matches!(
            create_repairs(&state, body(), "test").await,
            Err(AppError::BadRequest(_))
        ));

        // Same customer again, but one garment has not been collected.
        sqlx::query("UPDATE orders SET measurement_id=(SELECT measurement_id FROM orders WHERE id=$1), status='pending', collected_at=NULL WHERE id=$2")
            .bind(orders[0])
            .bind(orders[1])
            .execute(&db)
            .await
            .unwrap();
        assert!(matches!(
            create_repairs(&state, body(), "test").await,
            Err(AppError::BadRequest(_))
        ));
        let invoices: i64 = sqlx::query_scalar("SELECT count(*) FROM invoices WHERE kind='repair'")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(invoices, 0);
    }

    #[sqlx::test]
    async fn receiving_records_the_payment_and_clears_the_balance(db: PgPool) {
        let (state, order_id, repair_id, repair) = open_repair(&db, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "completed" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        // More than the balance is refused and leaves the repair uncollected.
        assert!(matches!(
            receive_order_repair(
                &state,
                order_id,
                repair_id,
                &test_support::paid(&[(12.0, PaymentType::Cash)]),
                "test"
            )
            .await,
            Err(AppError::BadRequest(_))
        ));
        receive_order_repair(
            &state,
            order_id,
            repair_id,
            &test_support::paid(&[(11.0, PaymentType::Card)]),
            "test",
        )
        .await
        .unwrap();
        let (_, balance, paid) = status(&db, repair.invoice_id).await;
        assert_eq!((balance, paid.as_str()), (0.0, "paid"));
    }

    #[sqlx::test]
    async fn a_repair_handover_can_be_paid_with_several_methods(pool: PgPool) {
        let (state, order_id, repair_id, repair) = open_repair(&pool, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "completed" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        let split = test_support::paid(&[(6.0, PaymentType::Cash), (5.0, PaymentType::Card)]);
        receive_order_repair(&state, order_id, repair_id, &split, "test")
            .await
            .unwrap();
        let (_, balance, paid) = status(&pool, repair.invoice_id).await;
        assert_eq!((balance, paid.as_str()), (0.0, "paid"));
    }

    #[sqlx::test]
    async fn cancelling_a_repair_credits_its_invoice_to_zero(db: PgPool) {
        let (state, order_id, repair_id, repair) = open_repair(&db, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "cancelled" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        let (total, balance, _) = status(&db, repair.invoice_id).await;
        assert_eq!((total, balance), (0.0, 0.0));
        // A cancelled repair cannot be reopened or repriced.
        assert!(matches!(
            update_order_repair(
                &state,
                order_id,
                repair_id,
                from_value(json!({ "status": "open" })).unwrap(),
                "test"
            )
            .await,
            Err(AppError::BadRequest(_))
        ));
    }

    #[sqlx::test]
    async fn a_paid_repair_cannot_be_cancelled_without_a_refund(db: PgPool) {
        let (state, order_id, repair_id, _) = open_repair(&db, 11.0).await;
        update_order_repair(
            &state,
            order_id,
            repair_id,
            from_value(json!({ "status": "completed" })).unwrap(),
            "test",
        )
        .await
        .unwrap();
        receive_order_repair(
            &state,
            order_id,
            repair_id,
            &test_support::paid(&[(5.0, PaymentType::Cash)]),
            "test",
        )
        .await
        .unwrap();
        assert!(matches!(
            update_order_repair(
                &state,
                order_id,
                repair_id,
                from_value(json!({ "status": "cancelled" })).unwrap(),
                "test"
            )
            .await,
            Err(AppError::BadRequest(_))
        ));
    }
}
