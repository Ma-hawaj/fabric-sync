use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec, SearchReference, SearchSpec},
    state::AppState,
};

use super::types::{AssignmentRow, OrderRow, ProgressRow, RepairRow, StageRow};

// `balance_due` and `payment_method` are shown as columns on the orders page
// and so have to be sortable and filterable; they are derived here rather
// than in the browser, which is the only place that can page over them.
//
// `current_stage` mirrors `stage_applies`/`assemble_stages`/
// `current_stage_name`, and the precedence of `currentStageLabel` in
// `frontend/src/features/orders/lib/order-tracking.ts`, so the Stage filter
// can run in the database instead of over every row in the browser: no
// applicable pending stage at all is 'Completed' (checked first, same as the
// frontend); otherwise no progress recorded yet is 'Not started'; otherwise
// the next stage's name. It intentionally computes its own effective
// production location (explicit `production_branch_id`, falling back to the
// single-stock-location inference) via a lateral subquery — the plain
// `production_location_id`/`production_location` columns below stay the raw
// explicit-only join, unchanged, because
// `service::effective_production` still needs to tell an explicit assignment
// apart from an inferred one for display (`productionLocationInferred`). The
// two must not be conflated. `effective_production_location` is the same
// fallback as a displayable column, so the Production filter matches what the
// table shows rather than only explicitly assigned rows.
// The toolbar's search box. An order sits on one sale invoice (`INV-`) and
// may have come back on repair invoices (`REP-`); a bare number tries every
// reference, and from four digits up the customer's mobile too.
const SEARCH: SearchSpec = SearchSpec {
    references: &[
        SearchReference::one("ORD", "order_number"),
        SearchReference::one("INV", "invoice_number"),
        SearchReference::many("REP", "repair_invoice_numbers"),
        SearchReference::one("C", "customer_number"),
    ],
    phones: "customer_mobile",
    names: "customer_name",
};

const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            o.id,
            o.order_number,
            o.invoice_id,
            i.invoice_number,
            i.invoice_date,
            i.target_date,
            o.measurement_id,
            c.id AS customer_id,
            c.customer_number,
            c.name AS customer_name,
            c.mobile_no AS customer_mobile,
            c.address AS customer_address,
            COALESCE(mat.name, o.customer_material_description, 'Unknown material') AS material,
            o.material_source,
            CASE WHEN o.material_source = 'customer' THEN 'Customer material' ELSE COALESCE(mat.name, 'Unknown material') END AS material_filter,
            mat.sku AS material_sku,
            o.material_id,
            o.material_amount::float8 AS material_amount,
            o.price::float8 AS price,
            o.is_urgent,
            o.urgent_charge::float8 AS urgent_charge,
            o.status,
            oc.outcome, oc.reason AS closure_reason, oc.closed_at, oc.closed_by,
            oc.credited_amount::float8 AS credit_amount,
            oc.retained_charge::float8 AS retained_charge,
            oc.restored_material_quantity::float8 AS restored_material_quantity,
            o.collected_at,
            o.ready_at,
            o.ready_by,
            o.thobe_type,
            o.f_pocket,
            o.s_pocket,
            o.collar,
            o.sleeve,
            o.patti,
            o.emd,
            o.more_details,
            o.design_group,
            -- Whether the workshop has this order on paper as it stands now.
            order_sheet_version(o, i) AS sheet_version,
            CASE
                WHEN sheet.order_number IS NULL THEN 'not_printed'
                WHEN sheet.sheet_version = order_sheet_version(o, i) THEN 'printed'
                WHEN sheet.dismissed_version = order_sheet_version(o, i)
                    THEN CASE WHEN sheet.sheet_version IS NULL THEN 'not_needed' ELSE 'dismissed' END
                WHEN sheet.sheet_version IS NULL THEN 'not_printed'
                ELSE 'changed'
            END AS sheet_status,
            sheet.printed_at AS sheet_printed_at,
            sheet.printed_by AS sheet_printed_by,
            sheet.dismissed_at AS sheet_dismissed_at,
            sheet.dismissed_by AS sheet_dismissed_by,
            o.production_branch_id AS production_location_id,
            prod.name AS production_location,
            CASE WHEN o.material_source = 'shop' THEN o.material_stock_branch_id END AS material_location_id,
            origin.name AS material_location,
            CASE WHEN i.collection_method = 'pickup' THEN i.branch_id END AS receiving_location_id,
            i.collection_method,
            CASE WHEN i.collection_method = 'pickup' THEN recv.name END AS receiving_location,
            -- What the table shows and filters on: the explicit assignment
            -- when staff set one, otherwise the single-stock-location
            -- inference below (the same material location the Made At picker
            -- draws from). Filtering on the effective value keeps the filter
            -- consistent with the displayed location.
            COALESCE(prod.name, inferred.branch_name) AS effective_production_location,
            i.total_price::float8 AS invoice_total_price,
            balance.amount_paid::float8 AS invoice_amount_paid,
            balance.payment_status AS invoice_payment_status,
            i.gift_card_redeemed::float8 AS invoice_gift_card_redeemed,
            -- Unlike the list page's own balance, this one nets off gift
            -- card tender too — it is what the collect dialog collects.
            balance.balance_due::float8 AS invoice_balance_due,
            method.payment_type AS invoice_payment_method,
            balance.balance_due::float8 AS balance_due,
            method.payment_type AS payment_method,
            -- A garment back for rework (booked in and not yet handed back
            -- or cancelled) is the repairs workflow's, timed from its own
            -- booking date, so production views filter it out on this.
            EXISTS (
                SELECT 1 FROM order_repairs r
                WHERE r.order_id = o.id
                  AND r.status IN ('open', 'in_progress', 'completed')
            ) AS has_active_repair,
            CASE
                WHEN oc.outcome = 'cancelled' THEN 'Cancelled'
                WHEN oc.outcome = 'returned' THEN 'Returned'
                WHEN next_stage.name IS NULL THEN 'Completed'
                WHEN NOT EXISTS (
                    SELECT 1 FROM order_stage_progress p WHERE p.order_id = o.id
                ) THEN 'Not started'
                ELSE next_stage.name
            END AS current_stage,
            -- For the search box only: the repair invoices this garment came
            -- back on, so `REP-5` finds the order it repaired.
            ARRAY(
                SELECT ri.invoice_number
                FROM order_repairs r
                JOIN invoices ri ON ri.id = r.invoice_id
                WHERE r.order_id = o.id
            ) AS repair_invoice_numbers
        FROM orders o
        JOIN order_outcomes oc ON oc.order_id = o.id
        JOIN invoices i ON i.id = o.invoice_id
        JOIN measurements m ON m.id = o.measurement_id
        JOIN customers c ON c.id = m.customer_id
        LEFT JOIN order_sheet_prints sheet ON sheet.order_number = o.order_number
        LEFT JOIN materials mat ON mat.id = o.material_id
        LEFT JOIN branch prod ON prod.id = o.production_branch_id
        LEFT JOIN branch origin ON origin.id = CASE WHEN o.material_source = 'shop' THEN o.material_stock_branch_id END
        LEFT JOIN branch recv ON recv.id = i.branch_id
        -- The invoice's money state, derived from the payments ledger: the
        -- table stores only the total, so the paid sum, the status and the
        -- latest method are worked out here — mirrors fetch_invoice_detail.
        LEFT JOIN invoice_balances balance ON balance.invoice_id = i.id
        LEFT JOIN LATERAL (
            SELECT payment_type
            FROM invoice_payments
            WHERE invoice_id = i.id
            ORDER BY paid_at DESC, id DESC
            LIMIT 1
        ) method ON true
        -- Single-stock-location inference, scoped to this order's material,
        -- for the `current_stage` expression and the effective production
        -- location above — mirrors
        -- `single_stock_locations`/`effective_production` in Rust.
        LEFT JOIN LATERAL (
            SELECT (array_agg(ms.branch_id))[1] AS branch_id,
                   (array_agg(b.name))[1] AS branch_name
            FROM material_stock ms
            JOIN branch b ON b.id = ms.branch_id
            WHERE ms.material_id = o.material_id
              AND ms.quantity > 0
              AND b.is_active
              AND b.holds_stock AND b.produces_orders
            GROUP BY ms.material_id
            HAVING COUNT(DISTINCT ms.branch_id) = 1
        ) inferred ON true
        -- The first active, applicable, not-yet-recorded stage — computed
        -- once here rather than repeated in the CASE above.
        LEFT JOIN LATERAL (
            SELECT s.name
            FROM order_stages s
            WHERE s.is_active
              AND NOT EXISTS (
                  SELECT 1 FROM order_stage_progress p2
                  WHERE p2.order_id = o.id AND p2.stage_id = s.id
              )
              AND (
                  NOT s.requires_delivery
                  OR (
                      COALESCE(o.production_branch_id, inferred.branch_id) IS NOT NULL
                      AND i.collection_method = 'pickup'
                      AND i.branch_id IS NOT NULL
                      AND COALESCE(o.production_branch_id, inferred.branch_id) <> i.branch_id
                  )
              )
            ORDER BY s.sort_order, s.name
            LIMIT 1
        ) next_stage ON true
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("search", ColumnDef::search(&SEARCH)),
        (
            "orderNumber",
            ColumnDef::new("order_number", ColumnKind::Number),
        ),
        ("invoiceId", ColumnDef::new("invoice_id", ColumnKind::Uuid)),
        (
            "invoiceNumber",
            ColumnDef::new("invoice_number", ColumnKind::Number),
        ),
        (
            "invoiceDate",
            ColumnDef::new("invoice_date", ColumnKind::Date),
        ),
        (
            "customerName",
            ColumnDef::new("customer_name", ColumnKind::Text),
        ),
        // The order form's "Same as last time" looks up a customer's most
        // recent order by id; names and numbers aren't unique enough for that.
        (
            "customerId",
            ColumnDef::new("customer_id", ColumnKind::Uuid),
        ),
        (
            "customerNumber",
            ColumnDef::new("customer_number", ColumnKind::Number),
        ),
        (
            "customerMobile",
            ColumnDef::new("customer_mobile", ColumnKind::Text),
        ),
        (
            "material",
            ColumnDef::new("material_filter", ColumnKind::Text),
        ),
        (
            "materialAmount",
            ColumnDef::new("material_amount", ColumnKind::Number),
        ),
        ("price", ColumnDef::new("price", ColumnKind::Number)),
        ("status", ColumnDef::new("status", ColumnKind::Text)),
        // The quick filters' columns: the promised date (Overdue, Due this
        // week), the urgent flag, and when the garment became ready (Ready
        // for pickup sorts oldest first).
        (
            "targetDate",
            ColumnDef::new("target_date", ColumnKind::Date),
        ),
        ("isUrgent", ColumnDef::new("is_urgent", ColumnKind::Bool)),
        (
            "hasActiveRepair",
            ColumnDef::new("has_active_repair", ColumnKind::Bool),
        ),
        ("readyAt", ColumnDef::new("ready_at", ColumnKind::Date)),
        ("outcome", ColumnDef::new("outcome", ColumnKind::Text)),
        (
            "collectedAt",
            ColumnDef::new("collected_at", ColumnKind::Date),
        ),
        (
            "invoicePaymentStatus",
            ColumnDef::new("invoice_payment_status", ColumnKind::Text),
        ),
        (
            "balanceDue",
            ColumnDef::new("balance_due", ColumnKind::Number),
        ),
        (
            "paymentMethod",
            ColumnDef::new("payment_method", ColumnKind::Text),
        ),
        ("stage", ColumnDef::new("current_stage", ColumnKind::Text)),
        // `not_printed`, `not_needed`, `changed`, `dismissed`
        // or `printed`.
        (
            "sheetStatus",
            ColumnDef::new("sheet_status", ColumnKind::Text),
        ),
        (
            "receivingLocation",
            ColumnDef::new("receiving_location", ColumnKind::Text),
        ),
        (
            "productionLocation",
            ColumnDef::new("effective_production_location", ColumnKind::Text),
        ),
    ],
    default_order: "id DESC",
};

pub async fn list_orders(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<OrderRow>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn get_order(state: &AppState, order_id: Uuid) -> Result<Option<OrderRow>, AppError> {
    list::fetch_by_id(state.db(), &SPEC, order_id).await
}

/// Records the sheets staff confirmed printing, replacing each order's earlier
/// print. Numbers with no order left (removed from its invoice meanwhile) are
/// passed over.
pub async fn record_sheet_prints(
    state: &AppState,
    order_numbers: &[i64],
    versions: &[String],
    actor: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO order_sheet_prints (order_number, sheet_version, printed_at, printed_by)
        SELECT DISTINCT ON (o.order_number) o.order_number, printed.version, now(), $3
        FROM unnest($1::bigint[], $2::text[]) AS printed(order_number, version)
        JOIN orders o ON o.order_number = printed.order_number
        ORDER BY o.order_number
        ON CONFLICT (order_number) DO UPDATE
        SET sheet_version = EXCLUDED.sheet_version,
            printed_at = EXCLUDED.printed_at,
            printed_by = EXCLUDED.printed_by,
            -- Given for the sheet this one replaces.
            dismissed_version = NULL,
            dismissed_at = NULL,
            dismissed_by = NULL
        "#,
        order_numbers,
        versions,
        actor,
    )
    .execute(state.db())
    .await?;
    Ok(())
}

/// Records that these orders need no sheet as they stand, and returns how many
/// were recorded. An order changed since the version given is passed over.
pub async fn dismiss_sheets(
    tx: &mut sqlx::PgTransaction<'_>,
    order_numbers: &[i64],
    versions: &[String],
    actor: &str,
) -> Result<u64, sqlx::Error> {
    let recorded = sqlx::query!(
        r#"
        INSERT INTO order_sheet_prints
            (order_number, dismissed_version, dismissed_at, dismissed_by)
        SELECT o.order_number, dismissed.version, now(), $3
        FROM unnest($1::bigint[], $2::text[]) AS dismissed(order_number, version)
        JOIN orders o ON o.order_number = dismissed.order_number
        JOIN invoices i ON i.id = o.invoice_id
        WHERE order_sheet_version(o, i) = dismissed.version
        ON CONFLICT (order_number) DO UPDATE
        SET dismissed_version = EXCLUDED.dismissed_version,
            dismissed_at = EXCLUDED.dismissed_at,
            dismissed_by = EXCLUDED.dismissed_by
        "#,
        order_numbers,
        versions,
        actor,
    )
    .execute(&mut **tx)
    .await?;
    Ok(recorded.rows_affected())
}

/// Unpaginated production rows for one customer on one invoice. Match the
/// customer through measurements, including separate snapshots on that invoice.
pub async fn customer_invoice_orders(
    state: &AppState,
    invoice_id: Uuid,
    customer_id: Uuid,
) -> Result<Vec<OrderRow>, AppError> {
    let sql = format!(
        "SELECT * FROM ({}) AS production_orders
         WHERE invoice_id = $1 AND measurement_id IN (
             SELECT id FROM measurements WHERE customer_id = $2
         ) ORDER BY order_number, id",
        SPEC.base_sql
    );
    Ok(sqlx::query_as::<_, OrderRow>(&sql)
        .bind(invoice_id)
        .bind(customer_id)
        .fetch_all(state.db())
        .await?)
}

/// Materials stocked at exactly one location that's actually usable (active,
/// holds stock, and has some quantity on hand) — the set a production location
/// can be safely inferred for. A material split across several qualifying
/// locations, or with none, is simply absent from the result; the caller falls
/// back to leaving it for staff to assign.
pub async fn single_stock_locations(
    state: &AppState,
    material_ids: &[Uuid],
) -> Result<Vec<(Uuid, Uuid, String)>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"
        SELECT
            ms.material_id AS "material_id!",
            (array_agg(ms.branch_id))[1] AS "branch_id!",
            (array_agg(b.name))[1] AS "branch_name!"
        FROM material_stock ms
        JOIN branch b ON b.id = ms.branch_id
        WHERE ms.material_id = ANY($1)
          AND ms.quantity > 0
          AND b.is_active
          AND b.holds_stock AND b.produces_orders
        GROUP BY ms.material_id
        HAVING COUNT(DISTINCT ms.branch_id) = 1
        "#,
        material_ids,
    )
    .fetch_all(state.db())
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| (row.material_id, row.branch_id, row.branch_name))
        .collect())
}

/// The whole stage catalog, retired stages included — a stage completed before
/// it was retired still belongs on that order's checklist, and the assembly
/// decides which ones to keep.
pub async fn list_stage_catalog(state: &AppState) -> Result<Vec<StageRow>, sqlx::Error> {
    sqlx::query_as!(
        StageRow,
        r#"
        SELECT id, name, sort_order, requires_delivery, is_active
        FROM order_stages
        ORDER BY sort_order, name
        "#
    )
    .fetch_all(state.db())
    .await
}

/// Every recorded stage action for the given orders, flat. The checklist is
/// built by overlaying these onto the catalog, so nothing is stored for a stage
/// nobody has touched yet.
pub async fn list_progress(
    state: &AppState,
    order_ids: &[Uuid],
) -> Result<Vec<ProgressRow>, sqlx::Error> {
    sqlx::query_as!(
        ProgressRow,
        r#"
        SELECT
            p.order_id,
            p.stage_id,
            p.status,
            p.completed_at,
            p.location_id,
            b.name AS "location?",
            p.notes
        FROM order_stage_progress p
        LEFT JOIN branch b ON b.id = p.location_id
        WHERE p.order_id = ANY($1)
        "#,
        order_ids,
    )
    .fetch_all(state.db())
    .await
}

/// Every recorded assignment for the given orders, flat — independent of
/// `list_progress`, since a stage is assignable whether or not it's been done.
pub async fn list_assignments(
    state: &AppState,
    order_ids: &[Uuid],
) -> Result<Vec<AssignmentRow>, sqlx::Error> {
    sqlx::query_as!(
        AssignmentRow,
        r#"
        SELECT order_id, stage_id, assignee_id, assignee_name
        FROM order_stage_assignments
        WHERE order_id = ANY($1)
        "#,
        order_ids,
    )
    .fetch_all(state.db())
    .await
}

/// Whether `user_id` is on the stage's staff list (`order_stage_workers`).
pub async fn is_stage_worker(
    state: &AppState,
    stage_id: Uuid,
    user_id: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM order_stage_workers WHERE stage_id = $1 AND user_id = $2
        ) AS "exists!"
        "#,
        stage_id,
        user_id,
    )
    .fetch_one(state.db())
    .await
}

/// Assigns a stage, overwriting any previous assignee. `assignee_name` is
/// resolved by the caller against the user directory rather than trusted from
/// the client — see `orders/service.rs::set_assignee`.
pub async fn set_assignee(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
    stage_id: Uuid,
    assignee_id: &str,
    assignee_name: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO order_stage_assignments (order_id, stage_id, assignee_id, assignee_name)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (order_id, stage_id)
        DO UPDATE SET
            assignee_id = EXCLUDED.assignee_id,
            assignee_name = EXCLUDED.assignee_name,
            assigned_at = now()
        "#,
        order_id,
        stage_id,
        assignee_id,
        assignee_name,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn clear_assignee(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
    stage_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        DELETE FROM order_stage_assignments
        WHERE order_id = $1 AND stage_id = $2
        "#,
        order_id,
        stage_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn list_repairs(
    state: &AppState,
    order_ids: &[Uuid],
) -> Result<Vec<RepairRow>, sqlx::Error> {
    // The repair's invoice is the only source of its price and balance.
    sqlx::query_as!(
        RepairRow,
        r#"
        SELECT
            r.id,
            r.order_id AS "order_id!",
            r.invoice_id,
            ri.invoice_number AS "invoice_number!",
            r.reason,
            r.reported_on,
            line.unit_price::float8 AS "charge!",
            b.net_total::float8 AS "invoice_total!",
            b.balance_due::float8 AS "balance_due!",
            b.payment_status AS "payment_status!",
            r.status,
            r.completed_at,
            r.received_at,
            r.fixed_measurement_id,
            r.notes
        FROM order_repairs r
        JOIN invoices ri ON ri.id = r.invoice_id
        JOIN invoice_items line ON line.id = r.invoice_item_id
        JOIN invoice_balances b ON b.invoice_id = r.invoice_id
        WHERE r.order_id = ANY($1)
        ORDER BY r.id
        "#,
        order_ids,
    )
    .fetch_all(state.db())
    .await
}

/// Repair rows use the same server-side list contract as orders and invoices.
const REPAIR_SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            r.id,
            r.order_id,
            g.order_number,
            r.product_item_id,
            g.sale_invoice_id AS invoice_id,
            i.invoice_number,
            r.invoice_id AS repair_invoice_id,
            ri.invoice_number AS repair_invoice_number,
            g.pickup_invoice_id,
            c.id AS customer_id,
            c.name AS customer_name,
            c.mobile_no AS customer_mobile,
            g.garment,
            r.reason,
            r.reported_on,
            line.unit_price::float8 AS charge,
            b.net_total::float8 AS invoice_total,
            b.balance_due::float8 AS balance_due,
            b.payment_status,
            r.status,
            r.completed_at,
            r.received_at,
            r.fixed_measurement_id,
            r.notes
        FROM order_repairs r
        JOIN repair_garments g ON g.repair_id = r.id
        JOIN invoices i ON i.id = g.sale_invoice_id
        JOIN invoices ri ON ri.id = r.invoice_id
        JOIN invoice_items line ON line.id = r.invoice_item_id
        JOIN invoice_balances b ON b.invoice_id = r.invoice_id
        JOIN customers c ON c.id = g.customer_id
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        (
            "orderNumber",
            ColumnDef::new("order_number", ColumnKind::Number),
        ),
        ("garment", ColumnDef::new("garment", ColumnKind::Text)),
        (
            "customerName",
            ColumnDef::new("customer_name", ColumnKind::Text),
        ),
        (
            "customerMobile",
            ColumnDef::new("customer_mobile", ColumnKind::Text),
        ),
        (
            "repairInvoiceNumber",
            ColumnDef::new("repair_invoice_number", ColumnKind::Number),
        ),
        ("reason", ColumnDef::new("reason", ColumnKind::Text)),
        (
            "reportedOn",
            ColumnDef::new("reported_on", ColumnKind::Date),
        ),
        ("status", ColumnDef::new("status", ColumnKind::Text)),
        ("charge", ColumnDef::new("charge", ColumnKind::Number)),
        (
            "balanceDue",
            ColumnDef::new("balance_due", ColumnKind::Number),
        ),
        // The Payment column's filter id is `payment`; `paymentStatus` is the
        // field the row carries.
        (
            "payment",
            ColumnDef::new("payment_status", ColumnKind::Text),
        ),
        (
            "paymentStatus",
            ColumnDef::new("payment_status", ColumnKind::Text),
        ),
    ],
    default_order: "reported_on DESC, id DESC",
};

pub async fn list_all_repairs(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<super::types::RepairListItem>, AppError> {
    list::fetch_page(state.db(), &REPAIR_SPEC, params).await
}

/// One repair by id, in the shape the list returns it.
pub async fn get_repair(
    state: &AppState,
    repair_id: Uuid,
) -> Result<Option<super::types::RepairListItem>, AppError> {
    list::fetch_by_id(state.db(), &REPAIR_SPEC, repair_id).await
}

/// Premade product lines on sales, for picking one to repair. `available` is
/// how many pieces of the line can still be booked in; see
/// `sold_product`, which re-reads it under lock when one is.
const SOLD_PRODUCT_SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            sold.id,
            sold.invoice_id,
            i.invoice_number,
            i.invoice_date,
            sold.description AS product_name,
            sold.quantity::float8 AS quantity,
            GREATEST(
                floor(sold.quantity - COALESCE(ret.quantity, 0))::bigint - rep.in_repair, 0
            ) AS available,
            party.customers,
            party.customer_names,
            party.customer_mobiles,
            party.repairable_for,
            'INV-' || i.invoice_number || ' ' || sold.description AS search_text,
            b.id AS branch_id,
            b.name AS branch_name
        FROM invoice_items sold
        JOIN invoices i ON i.id = sold.invoice_id
        LEFT JOIN branch b ON b.id = COALESCE(i.branch_id, i.issuing_branch_id)
        LEFT JOIN LATERAL (
            SELECT SUM(quantity) AS quantity
            FROM invoice_return_lines WHERE item_id = sold.id
        ) ret ON true
        CROSS JOIN LATERAL (
            SELECT count(*) AS in_repair
            FROM order_repairs
            WHERE product_item_id = sold.id
                AND status IN ('open', 'in_progress', 'completed')
        ) rep
        CROSS JOIN LATERAL (
            SELECT
                COALESCE(jsonb_agg(jsonb_build_object(
                    'customerId', c.id, 'name', c.name, 'mobileNo', c.mobile_no
                ) ORDER BY c.name, c.id), '[]') AS customers,
                string_agg(c.name, ', ') AS customer_names,
                string_agg(c.mobile_no, ', ') AS customer_mobiles,
                -- Who a piece can be repaired for: the people the sale names,
                -- or anybody when it names nobody.
                COALESCE(array_agg(c.id::text), ARRAY['walk-in']) AS repairable_for
            FROM customers c
            WHERE c.id = i.customer_id OR c.id IN (
                SELECT m.customer_id FROM orders o
                JOIN measurements m ON m.id = o.measurement_id
                WHERE o.invoice_id = i.id
            )
        ) party
        WHERE sold.kind = 'product'
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        (
            "invoiceNumber",
            ColumnDef::new("invoice_number", ColumnKind::Number),
        ),
        (
            "invoiceDate",
            ColumnDef::new("invoice_date", ColumnKind::Date),
        ),
        (
            "productName",
            ColumnDef::new("product_name", ColumnKind::Text),
        ),
        (
            "customerName",
            ColumnDef::new("customer_names", ColumnKind::Text),
        ),
        (
            "customerMobile",
            ColumnDef::new("customer_mobiles", ColumnKind::Text),
        ),
        (
            "repairableFor",
            ColumnDef::new("repairable_for", ColumnKind::TextArray),
        ),
        (
            "searchText",
            ColumnDef::new("search_text", ColumnKind::Text),
        ),
        ("available", ColumnDef::new("available", ColumnKind::Number)),
    ],
    default_order: "invoice_date DESC, id DESC",
};

pub async fn list_sold_products(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<super::types::SoldProduct>, AppError> {
    list::fetch_page(state.db(), &SOLD_PRODUCT_SPEC, params).await
}

/// One sold product line. Read it inside the transaction that holds its sale
/// invoice locked to act on `available`: every write that could change the
/// count (an edit, a return, another repair) takes that lock first.
pub async fn sold_product<'e>(
    db: impl sqlx::PgExecutor<'e>,
    item_id: Uuid,
) -> Result<Option<super::types::SoldProduct>, AppError> {
    list::fetch_by_id(db, &SOLD_PRODUCT_SPEC, item_id).await
}

/// The repair row locked. The service refuses a receive on a repair that is
/// not completed through this: a retry would otherwise record the handover
/// payment twice.
pub struct LockedRepair {
    pub status: String,
    pub invoice_id: Uuid,
    pub invoice_item_id: Uuid,
    pub reason: String,
}

/// The caller already holds the garment's sale invoice, matching the
/// invoice-before-repair lock order of the other order writes.
pub async fn lock_repair(
    tx: &mut sqlx::PgTransaction<'_>,
    repair_id: Uuid,
) -> Result<Option<LockedRepair>, sqlx::Error> {
    sqlx::query_as!(
        LockedRepair,
        r#"
        SELECT status, invoice_id, invoice_item_id, reason
        FROM order_repairs
        WHERE id = $1
        FOR UPDATE
        "#,
        repair_id,
    )
    .fetch_optional(&mut **tx)
    .await
}

/// What a repair is for, whichever kind of garment it is.
pub struct RepairGarment {
    pub order_id: Option<Uuid>,
    pub order_number: Option<i64>,
    pub garment: String,
    pub sale_invoice_id: Uuid,
    pub sale_invoice_number: i64,
    pub pickup_invoice_id: Uuid,
    pub customer_id: Uuid,
}

pub async fn repair_garment(
    state: &AppState,
    repair_id: Uuid,
) -> Result<Option<RepairGarment>, sqlx::Error> {
    sqlx::query_as!(
        RepairGarment,
        r#"
        SELECT r.order_id,
               g.order_number AS "order_number?",
               g.garment AS "garment!",
               g.sale_invoice_id AS "sale_invoice_id!",
               i.invoice_number AS "sale_invoice_number!",
               g.pickup_invoice_id AS "pickup_invoice_id!",
               g.customer_id AS "customer_id!"
        FROM order_repairs r
        JOIN repair_garments g ON g.repair_id = r.id
        JOIN invoices i ON i.id = g.sale_invoice_id
        WHERE r.id = $1
        "#,
        repair_id,
    )
    .fetch_optional(state.db())
    .await
}

/// Marks the repair received at handover. Payment is recorded on the repair
/// invoice via the invoice ledger (see callers).
pub async fn mark_repair_received(
    tx: &mut sqlx::PgTransaction<'_>,
    repair_id: Uuid,
    received_at: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE order_repairs
        SET status = 'received', received_at = $2
        WHERE id = $1
        "#,
        repair_id,
        received_at,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn set_repair_fixed_measurement(
    tx: &mut sqlx::PgTransaction<'_>,
    repair_id: Uuid,
    measurement_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE order_repairs
        SET fixed_measurement_id = $2
        WHERE id = $1
        "#,
        repair_id,
        measurement_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// The customer behind a repair's order, and where its sale was issued and
/// collected — a repair invoice is issued from the same place. The order's own
/// measurement snapshot never moves — the fix inserts a new row instead.
pub struct RepairOrderContext {
    pub customer_id: Uuid,
    pub order_number: i64,
    pub branch_id: Option<Uuid>,
    pub issuing_branch_id: Option<Uuid>,
}

pub async fn repair_order_context(
    state: &AppState,
    order_id: Uuid,
) -> Result<Option<RepairOrderContext>, sqlx::Error> {
    sqlx::query_as!(
        RepairOrderContext,
        r#"
        SELECT m.customer_id,
               o.order_number AS "order_number!",
               i.branch_id,
               i.issuing_branch_id
        FROM orders o
        JOIN measurements m ON m.id = o.measurement_id
        JOIN invoices i ON i.id = o.invoice_id
        WHERE o.id = $1
        "#,
        order_id,
    )
    .fetch_optional(state.db())
    .await
}

/// The order's invoice with the row locked. The service refuses a pickup on
/// an already-collected order through this: a retry would otherwise record
/// the pickup's payment twice.
pub struct LockedOrder {
    pub invoice_id: Uuid,
    pub status: String,
}

pub async fn lock_order(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
) -> Result<Option<LockedOrder>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT invoice_id, status
        FROM orders
        WHERE id = $1
        FOR UPDATE
        "#,
        order_id,
    )
    .fetch_optional(&mut **tx)
    .await?;

    Ok(row.map(|row| LockedOrder {
        invoice_id: row.invoice_id,
        status: row.status,
    }))
}

/// Marks the order collected. The caller holds the row locked (see
/// `lock_order`) and has refused already-collected rows.
pub async fn mark_collected(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE orders
        SET status = 'collected', collected_at = now()
        WHERE id = $1
        "#,
        order_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// True once every order on the invoice has been collected — the point at
/// which the customer has collected everything, so the remaining balance is
/// considered settled.
pub async fn invoice_fully_collected(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT COUNT(*) FILTER (WHERE o.status <> 'collected' AND oc.outcome = 'active') = 0
        FROM orders o JOIN order_outcomes oc ON oc.order_id = o.id
        WHERE o.invoice_id = $1
        "#,
        invoice_id,
    )
    .fetch_one(&mut **tx)
    .await
    .map(|all_collected| all_collected.unwrap_or(false))
}

/// COALESCE keeps the stored value when the caller omits the field, matching
/// the partial-update shape used across the other features. The flip side is
/// that a production location can be reassigned but not cleared back to NULL.
pub async fn update_order(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
    production_location_id: Option<Uuid>,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        UPDATE orders
        SET production_branch_id = COALESCE($2, production_branch_id)
        WHERE id = $1
        RETURNING id
        "#,
        order_id,
        production_location_id,
    )
    .fetch_optional(&mut **tx)
    .await
}

/// Records a stage as done or skipped. The upsert leans on the unique index,
/// so re-recording a stage overwrites the previous entry rather than stacking
/// duplicates.
pub async fn set_stage(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
    stage_id: Uuid,
    status: &str,
    location_id: Option<Uuid>,
    notes: Option<&str>,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO order_stage_progress (
            order_id, stage_id, status, location_id, notes
        )
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (order_id, stage_id)
        DO UPDATE SET
            status = EXCLUDED.status,
            completed_at = now(),
            location_id = EXCLUDED.location_id,
            notes = EXCLUDED.notes
        "#,
        order_id,
        stage_id,
        status,
        location_id,
        notes,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Undoes a stage by removing its row, which puts it back to pending — the
/// checklist is derived, so an absent row *is* "not done yet".
pub async fn clear_stage(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
    stage_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        DELETE FROM order_stage_progress
        WHERE order_id = $1 AND stage_id = $2
        "#,
        order_id,
        stage_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// The repair line's current price (what the invoice charges, VAT included).
pub async fn repair_charge(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_item_id: Uuid,
) -> Result<f64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT unit_price::float8 AS "charge!"
        FROM invoice_items
        WHERE id = $1 AND kind = 'repair'
        "#,
        invoice_item_id,
    )
    .fetch_one(&mut **tx)
    .await
}

pub async fn create_repair(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Option<Uuid>,
    product_item_id: Option<Uuid>,
    invoice_id: Uuid,
    invoice_item_id: Uuid,
    reason: &str,
    notes: Option<&str>,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        INSERT INTO order_repairs (order_id, product_item_id, invoice_id, invoice_item_id, reason, notes)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        "#,
        order_id,
        product_item_id,
        invoice_id,
        invoice_item_id,
        reason,
        notes,
    )
    .fetch_one(&mut **tx)
    .await
}

/// `completed_at` is written explicitly rather than COALESCEd, because moving a
/// repair back out of `completed` has to clear it — a stored timestamp must
/// never describe a repair that is open again. It is only touched when the
/// request actually changes the status.
pub async fn update_repair(
    tx: &mut sqlx::PgTransaction<'_>,
    repair_id: Uuid,
    reason: Option<&str>,
    status: Option<&str>,
    notes: Option<&str>,
    completed_at: Option<DateTime<Utc>>,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        UPDATE order_repairs
        SET reason = COALESCE($2, reason),
            status = COALESCE($3, status),
            notes = COALESCE($4, notes),
            completed_at = CASE WHEN $3::text IS NULL THEN completed_at ELSE $5 END
        WHERE id = $1
        RETURNING id
        "#,
        repair_id,
        reason,
        status,
        notes,
        completed_at,
    )
    .fetch_optional(&mut **tx)
    .await
}

/// The Orders page's quick filters are ordinary list filters on these columns;
/// this checks each one the frontend's presets rely on against a real query.
#[cfg(test)]
mod quick_filter_tests {
    use super::*;
    use crate::list::{parse, RawListParams};
    use chrono::NaiveDate;
    use serde_json::json;
    use sqlx::PgPool;

    fn params(filters: serde_json::Value, sort: Option<serde_json::Value>) -> ListParams {
        parse(RawListParams {
            page: None,
            per_page: None,
            sort: sort.map(|sort| sort.to_string()),
            filters: Some(filters.to_string()),
            join_operator: None,
        })
        .unwrap()
    }

    fn rule(id: &str, operator: &str, value: serde_json::Value) -> serde_json::Value {
        json!({ "id": id, "operator": operator, "value": value, "variant": "text" })
    }

    async fn ids(state: &AppState, params: ListParams) -> Vec<Uuid> {
        list_orders(state, &params)
            .await
            .unwrap()
            .data
            .into_iter()
            .map(|row| row.id)
            .collect()
    }

    #[sqlx::test]
    async fn presets_filter_on_promised_date_urgency_readiness_and_balance(db: PgPool) {
        let (invoice, orders, _, _) = crate::test_support::invoice(&db, 3, false).await;
        let state = crate::test_support::state(db.clone(), None, None).await;
        let today: NaiveDate = sqlx::query_scalar("SELECT current_date")
            .fetch_one(&db)
            .await
            .unwrap();
        let day = |offset: i64| (today + chrono::Duration::days(offset)).to_string();

        sqlx::query("UPDATE invoices SET target_date = $2::date WHERE id = $1")
            .bind(invoice)
            .bind(day(-2))
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("UPDATE orders SET is_urgent = true, urgent_charge = 5 WHERE id = $1")
            .bind(orders[0])
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("UPDATE orders SET status = 'ready', ready_at = now() WHERE id = $1")
            .bind(orders[2])
            .execute(&db)
            .await
            .unwrap();

        // Overdue: promised before today and still pending.
        let overdue = ids(
            &state,
            params(
                json!([
                    rule("targetDate", "lt", json!(day(0))),
                    rule("status", "inArray", json!(["pending"])),
                ]),
                Some(json!([{ "id": "targetDate", "desc": false }])),
            ),
        )
        .await;
        assert_eq!(overdue.len(), 2);
        assert!(!overdue.contains(&orders[2]));

        let row = get_order(&state, orders[0]).await.unwrap().unwrap();
        assert_eq!(row.target_date, Some(today - chrono::Duration::days(2)));

        // Urgent.
        let urgent = ids(
            &state,
            params(json!([rule("isUrgent", "eq", json!("true"))]), None),
        )
        .await;
        assert_eq!(urgent, vec![orders[0]]);

        // Ready, owes money — nothing has been paid on the invoice.
        let owing = ids(
            &state,
            params(
                json!([
                    rule("status", "inArray", json!(["ready"])),
                    rule("balanceDue", "gt", json!("0")),
                ]),
                Some(json!([{ "id": "readyAt", "desc": false }])),
            ),
        )
        .await;
        assert_eq!(owing, vec![orders[2]]);

        // Due this week: a promise three days out is in, overdue is then empty.
        sqlx::query("UPDATE invoices SET target_date = $2::date WHERE id = $1")
            .bind(invoice)
            .bind(day(3))
            .execute(&db)
            .await
            .unwrap();
        let this_week = ids(
            &state,
            params(
                json!([
                    rule("targetDate", "isBetween", json!([day(0), day(6)])),
                    rule("status", "inArray", json!(["pending"])),
                ]),
                None,
            ),
        )
        .await;
        assert_eq!(this_week.len(), 2);
        let overdue = ids(
            &state,
            params(json!([rule("targetDate", "lt", json!(day(0)))]), None),
        )
        .await;
        assert!(overdue.is_empty());
    }

    #[sqlx::test]
    async fn has_active_repair_is_true_until_the_repair_is_handed_back(db: PgPool) {
        let (_, orders, _, _) = crate::test_support::invoice(&db, 3, false).await;
        let state = crate::test_support::state(db.clone(), None, None).await;
        for order in &orders {
            crate::test_support::collect(&db, *order).await;
        }
        crate::test_support::repair(&db, orders[0], "Hem", 5.0, "open").await;
        crate::test_support::repair(&db, orders[1], "Collar", 5.0, "received").await;
        crate::test_support::repair(&db, orders[2], "Sleeve", 5.0, "completed").await;

        let mut active = ids(
            &state,
            params(json!([rule("hasActiveRepair", "eq", json!("true"))]), None),
        )
        .await;
        active.sort();
        let mut expected = vec![orders[0], orders[2]];
        expected.sort();
        assert_eq!(active, expected);

        let idle = ids(
            &state,
            params(json!([rule("hasActiveRepair", "eq", json!("false"))]), None),
        )
        .await;
        assert_eq!(idle, vec![orders[1]]);
    }
}
