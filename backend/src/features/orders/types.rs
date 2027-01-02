use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::features::customers::types::Measurement;

use crate::features::invoices::types::CreatePaymentInput;
pub use crate::features::invoices::types::PaymentType;

/// What a checklist entry can be set to. `Pending` is not a stored value — it
/// deletes the progress row, which is how a stage ticked by mistake is undone.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StageStatus {
    Pending,
    Done,
    Skipped,
}

impl StageStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Done => "done",
            Self::Skipped => "skipped",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RepairStatus {
    Open,
    InProgress,
    Completed,
    Cancelled,
    Received,
}

impl RepairStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::InProgress => "in_progress",
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Received => "received",
        }
    }
}

/// One row of the live `order_stages` catalog, in the shape the checklist
/// assembly needs. Distinct from `order_stages::types::OrderStage`, which is
/// that feature's API response.
#[derive(Clone, Debug)]
pub struct StageRow {
    pub id: Uuid,
    pub name: String,
    pub sort_order: i32,
    pub requires_delivery: bool,
    pub is_active: bool,
}

/// A recorded stage action, flat as it comes out of the database. One
/// checklist per order — a repair is tracked by its own record and status,
/// not by a second pass through these stages.
#[derive(Clone, Debug, sqlx::FromRow)]
pub struct ProgressRow {
    pub order_id: Uuid,
    pub stage_id: Uuid,
    pub status: String,
    pub completed_at: DateTime<Utc>,
    pub location_id: Option<Uuid>,
    pub location: Option<String>,
    pub notes: Option<String>,
}

/// Who is assigned to a stage, independent of `ProgressRow` — a stage is
/// assignable before it is done, so this can't live on a row that only
/// exists once one is.
#[derive(Clone, Debug)]
pub struct AssignmentRow {
    pub order_id: Uuid,
    pub stage_id: Uuid,
    pub assignee_id: String,
    pub assignee_name: String,
}

#[derive(Clone, Debug)]
pub struct RepairRow {
    pub id: Uuid,
    pub order_id: Uuid,
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    pub reason: String,
    pub reported_on: NaiveDate,
    pub charge: f64,
    pub invoice_total: f64,
    pub balance_due: f64,
    pub payment_status: String,
    pub status: String,
    pub completed_at: Option<DateTime<Utc>>,
    pub received_at: Option<DateTime<Utc>>,
    pub fixed_measurement_id: Option<Uuid>,
    pub notes: Option<String>,
}

/// An order as the list query returns it, before the checklist and repairs are
/// assembled onto it. Decodes straight off a paginated row — `balance_due`,
/// `payment_method` and `current_stage` exist only in the SQL (see
/// `repository::SPEC`), to be sorted or filtered on; `FromRow` ignores a
/// selected column with no matching field, so they need no counterpart here.
#[derive(Clone, Debug, sqlx::FromRow)]
pub struct OrderRow {
    pub customer_address: Option<String>,
    pub id: Uuid,
    /// The tailor-quotable number (`ORD-###`), DB-assigned like
    /// `invoices.invoice_number`.
    pub order_number: i64,
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    pub invoice_date: DateTime<Utc>,
    pub measurement_id: Uuid,
    pub customer_id: Uuid,
    pub customer_number: i64,
    pub customer_name: String,
    pub customer_mobile: String,
    pub material: String,
    pub material_source: String,
    pub material_sku: Option<String>,
    pub material_id: Option<Uuid>,
    pub material_amount: f64,
    pub price: f64,
    pub is_urgent: bool,
    pub urgent_charge: f64,
    pub status: String,
    pub outcome: String,
    pub closure_reason: Option<String>,
    pub closed_at: Option<DateTime<Utc>>,
    pub closed_by: Option<String>,
    pub credit_amount: Option<f64>,
    pub retained_charge: f64,
    pub restored_material_quantity: f64,
    /// When the customer collected the garment, stamped automatically when
    /// the order is collected. Null while the order is still pending.
    pub collected_at: Option<DateTime<Utc>>,
    pub ready_at: Option<DateTime<Utc>>,
    pub ready_by: Option<String>,
    /// The invoice's promised date (`invoices.target_date`), when staff set
    /// one. What the Overdue and Due-this-week quick filters compare against.
    pub target_date: Option<NaiveDate>,
    /// The made-to-measure design choices, as stored on `orders` — the same
    /// columns the invoice document already renders per line. Exposed here so
    /// the order detail page and the printed order sheet can show them without
    /// going through the parent invoice.
    pub thobe_type: Option<String>,
    pub f_pocket: Option<String>,
    pub s_pocket: Option<String>,
    pub collar: Option<String>,
    pub sleeve: Option<String>,
    pub patti: Option<String>,
    pub emd: Option<String>,
    pub more_details: Option<String>,
    pub design_group: Option<Uuid>,
    /// Fingerprint of what this order's production sheet says now.
    pub sheet_version: String,
    /// `not_printed`, `not_needed` (never printed, and staff said it needs no
    /// sheet), `changed` (edited since it was printed), `dismissed` (edited, but
    /// staff said it needs no new sheet) or `printed`.
    pub sheet_status: String,
    pub sheet_printed_at: Option<DateTime<Utc>>,
    pub sheet_printed_by: Option<String>,
    pub sheet_dismissed_at: Option<DateTime<Utc>>,
    pub sheet_dismissed_by: Option<String>,
    pub production_location_id: Option<Uuid>,
    pub production_location: Option<String>,
    pub material_location_id: Option<Uuid>,
    pub material_location: Option<String>,
    pub receiving_location_id: Option<Uuid>,
    pub collection_method: String,
    pub receiving_location: Option<String>,
    pub invoice_total_price: f64,
    pub invoice_amount_paid: f64,
    pub invoice_payment_status: String,
    pub invoice_balance_due: f64,
    /// Gift card tender on the invoice: settled alongside payments, so the
    /// collect dialog shows it rather than leaving a gap between the total
    /// and what was paid.
    pub invoice_gift_card_redeemed: f64,
    /// The method of the invoice's most recent payment, if any.
    pub invoice_payment_method: Option<String>,
}

/// One entry of an assembled checklist: a stage from the catalog plus whatever
/// has been recorded against it on this pass.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderStageEntry {
    pub stage_id: Uuid,
    pub name: String,
    pub sort_order: i32,
    pub requires_delivery: bool,
    /// False when a delivery stage doesn't apply to this order because the
    /// garment is produced where the customer collects it. An entry that isn't
    /// applicable never blocks the order.
    pub applicable: bool,
    /// `"pending"`, `"done"`, or `"skipped"`.
    pub status: String,
    /// Derived, not stored: the moment the previous stage finished (or the
    /// pass began, for the first stage). Only set for a stage that has been
    /// recorded, or the one currently outstanding — a stage further down the
    /// queue has nothing to chain from yet.
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub location_id: Option<Uuid>,
    pub location: Option<String>,
    pub notes: Option<String>,
    /// Who is assigned, if anyone — independent of `status`, since a stage can
    /// be assigned before it's done.
    pub assignee_id: Option<String>,
    pub assignee_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderRepair {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    pub reason: String,
    pub reported_on: NaiveDate,
    /// What the customer is charged, VAT included: the repair invoice's total.
    pub charge: f64,
    pub invoice_total: f64,
    pub balance_due: f64,
    pub payment_status: String,
    pub status: String,
    pub completed_at: Option<DateTime<Utc>>,
    pub received_at: Option<DateTime<Utc>>,
    pub fixed_measurement_id: Option<Uuid>,
    pub notes: Option<String>,
}

// One row of GET /orders — an order line joined with its invoice, customer,
// and material for the orders list page, plus the invoice's payment state so
// the page can show balance due and settle it via collect_order, and the
// production checklist and repair history for the tracking sheet.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderListItem {
    pub customer_address: Option<String>,
    pub collection_method: String,
    pub id: Uuid,
    /// The tailor-quotable number (`ORD-###`), DB-assigned like
    /// `invoices.invoice_number`. A bare number here; consumers prefix it.
    pub order_number: i64,
    pub invoice_id: Uuid,
    /// The parent invoice's number, carried on the list row so the orders
    /// table can show both numbers without a second lookup.
    pub invoice_number: i64,
    pub invoice_date: DateTime<Utc>,
    pub measurement_id: Uuid,
    pub customer_id: Uuid,
    pub customer_number: i64,
    pub customer_name: String,
    pub customer_mobile: String,
    pub material: String,
    pub material_source: String,
    pub material_sku: Option<String>,
    pub material_amount: f64,
    pub price: f64,
    pub is_urgent: bool,
    pub urgent_charge: f64,
    pub status: String,
    pub outcome: String,
    pub closure_reason: Option<String>,
    pub closed_at: Option<DateTime<Utc>>,
    pub closed_by: Option<String>,
    pub credit_amount: Option<f64>,
    pub retained_charge: f64,
    pub restored_material_quantity: f64,
    /// When the customer collected the garment, stamped automatically when
    /// the order is collected. Null while the order is still pending.
    pub collected_at: Option<DateTime<Utc>>,
    pub ready_at: Option<DateTime<Utc>>,
    pub ready_by: Option<String>,
    /// The invoice's promised date (`invoices.target_date`), when staff set
    /// one. What the Overdue and Due-this-week quick filters compare against.
    pub target_date: Option<NaiveDate>,
    /// The made-to-measure design choices, as stored on `orders` — the same
    /// values the invoice document renders as chips per line. Carried on the
    /// list row (not just the detail) so the tracking sheet and the printed
    /// order sheet read from one shape.
    pub thobe_type: Option<String>,
    pub f_pocket: Option<String>,
    pub s_pocket: Option<String>,
    pub collar: Option<String>,
    pub sleeve: Option<String>,
    pub patti: Option<String>,
    pub emd: Option<String>,
    /// Free-text line note, printed beneath the design chips on the document.
    pub more_details: Option<String>,
    /// Set on each order of one design cut from several materials (see
    /// `orders.design_group`); the production sheet prints their designs once.
    pub design_group: Option<Uuid>,
    /// Fingerprint of what this order's production sheet says now, so a
    /// dismissal covers only what staff were looking at. A print
    /// is confirmed with the version in `OrderSheets` instead, the one rendered.
    pub sheet_version: String,
    /// `not_printed`, `not_needed` (never printed, and staff said it needs no
    /// sheet), `changed` (edited since it was printed), `dismissed` (edited, but
    /// staff said it needs no new sheet) or `printed`.
    pub sheet_status: String,
    /// When and by whom it was last printed. Both null when it never was, or
    /// was in work before prints were recorded.
    pub sheet_printed_at: Option<DateTime<Utc>>,
    pub sheet_printed_by: Option<String>,
    /// When and by whom the sheet was last said not to be needed; cleared by printing.
    pub sheet_dismissed_at: Option<DateTime<Utc>>,
    pub sheet_dismissed_by: Option<String>,
    /// Where the garment is made. Only when this differs from the receiving
    /// location does a delivery stage apply. An explicit assignment (via PATCH)
    /// always wins; absent one, a material stocked at exactly one location is
    /// inferred — see `production_location_inferred`.
    pub production_location_id: Option<Uuid>,
    pub production_location: Option<String>,
    pub material_location_id: Option<Uuid>,
    pub material_location: Option<String>,
    /// True when `production_location_id` was inferred from `material_stock`
    /// rather than assigned by staff. Never true alongside a stored
    /// `orders.production_branch_id` — an explicit assignment always displaces
    /// the inference.
    pub production_location_inferred: bool,
    /// Where the customer collects, taken from the invoice's branch.
    pub receiving_location_id: Option<Uuid>,
    pub receiving_location: Option<String>,
    pub stages: Vec<OrderStageEntry>,
    /// Name of the first applicable stage still outstanding, or `None` once the
    /// build is finished.
    pub current_stage: Option<String>,
    pub repairs: Vec<OrderRepair>,
    pub invoice_total_price: f64,
    pub invoice_amount_paid: f64,
    pub invoice_payment_status: String,
    pub invoice_balance_due: f64,
    /// Gift card tender on the invoice: settled alongside payments, so the
    /// collect dialog shows it rather than leaving a gap between the total
    /// and what was paid.
    pub invoice_gift_card_redeemed: f64,
    /// The method of the invoice's most recent payment, if any.
    pub invoice_payment_method: Option<String>,
}

/// One order, everything the list row carries plus the details a standalone
/// page and a printed order document need: the human-readable invoice number
/// and the measurement snapshot the garment was cut to.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderDetail {
    #[serde(flatten)]
    pub order: OrderListItem,
    pub invoice_number: i64,
    pub measurement: Measurement,
}

/// Body for `POST /orders/:id/collect` — marks the order collected and records
/// the payments taken at that pickup, one per method used. An empty list
/// collects with no money. The invoice is settled in full only once every
/// order on it is collected *and* the balance reaches zero — see
/// `collect_order`. Unknown fields are refused so the old `amount` and
/// `paymentType` can't be silently ignored.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CollectOrderInput {
    #[serde(default)]
    pub payments: Vec<CreatePaymentInput>,
}

/// Only the production location is editable on an order; everything else is
/// fixed by the invoice that created it.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateOrderInput {
    pub production_location_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetStageInput {
    pub status: StageStatus,
    /// Where a delivery stage delivered to. Required when completing a stage
    /// that needs a delivery.
    pub location_id: Option<Uuid>,
    pub notes: Option<String>,
}

/// Body for `PUT /orders/:id/current-stage`: the stage the garment is at now.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveToStageInput {
    /// `null` means every stage is finished.
    pub stage_id: Option<Uuid>,
    /// Moving back reopens recorded stages, losing their times and notes, so
    /// the caller has to say it means to. Without it such a move is a 409,
    /// which also catches a page showing out-of-date progress.
    #[serde(default)]
    pub reopen: bool,
}

/// Body for `PUT /orders/:id/stages/:stageId/assignee`. `None` (omitted or
/// explicit `null` — the body has no other field, so the two are
/// indistinguishable and mean the same thing here) clears the assignment.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssignStageInput {
    pub assignee_id: Option<String>,
}

/// One-order shorthand for tests; the API only takes `CreateRepairsInput`.
#[cfg(test)]
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRepairInput {
    pub measurement: Option<crate::features::customers::types::CreateMeasurementInput>,
    pub reason: String,
    #[serde(default)]
    pub charge: f64,
    /// Money the customer pays when the repair is booked in; optional.
    #[serde(default)]
    pub amount_paid: f64,
    #[serde(default)]
    pub payment_type: Option<PaymentType>,
    pub notes: Option<String>,
}

/// One garment in a repair visit.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRepairItemInput {
    /// The tailored garment, or `product_item_id`; exactly one of the two.
    #[serde(default)]
    pub order_id: Option<Uuid>,
    /// A premade product the customer bought: its line on the sale invoice.
    /// One entry is one piece, so two of the same product are two entries.
    #[serde(default)]
    pub product_item_id: Option<Uuid>,
    pub reason: String,
    #[serde(default)]
    pub charge: f64,
    pub notes: Option<String>,
    pub measurement: Option<crate::features::customers::types::CreateMeasurementInput>,
}

/// Body for `POST /repairs`: everything one customer brought back in a visit,
/// billed on a single invoice.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRepairsInput {
    pub items: Vec<CreateRepairItemInput>,
    #[serde(default)]
    pub amount_paid: f64,
    #[serde(default)]
    pub payment_type: Option<PaymentType>,
    /// The branch handling the repair: the repair invoice is issued there and
    /// the customer collects there. A garment can come back to a different
    /// branch from the one that sold it. Omitted, the invoice copies the
    /// first garment's original sale.
    #[serde(default)]
    pub branch_id: Option<Uuid>,
    /// Who the repair is for. Only needed when the garments don't say: every
    /// item is a product, and its sale names no customer or several.
    #[serde(default)]
    pub customer_id: Option<Uuid>,
}

/// A premade product line that could be repaired, as `GET /repairs/products`
/// lists them for the repair picker.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SoldProduct {
    /// The sale line, sent back as `productItemId`.
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    pub invoice_date: DateTime<Utc>,
    pub product_name: String,
    pub quantity: f64,
    /// Pieces that can still be booked in: sold, less those returned and
    /// those already in repair.
    pub available: i64,
    /// Everyone the sale names. Empty for a walk-in.
    #[sqlx(json)]
    pub customers: Vec<SoldProductCustomer>,
    pub branch_id: Option<Uuid>,
    pub branch_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoldProductCustomer {
    pub customer_id: Uuid,
    pub name: String,
    pub mobile_no: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedRepairs {
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    pub repair_ids: Vec<Uuid>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateRepairInput {
    pub reason: Option<String>,
    pub charge: Option<f64>,
    pub status: Option<RepairStatus>,
    pub notes: Option<String>,
}

/// Body for `POST /repairs/:repairId/receive` — hands the repaired
/// garment back to the customer after completion. `payments` are recorded on
/// the repair's invoice, one per method used; an empty list hands the garment
/// over with no money. Unknown fields are refused, as for `CollectOrderInput`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReceiveRepairInput {
    #[serde(default)]
    pub payments: Vec<CreatePaymentInput>,
}

/// Body for `PUT /repairs/:repairId/measurement` — records the measurement fix
/// a repair needed, for future orders. An order's own snapshot never moves; the fix is resolved like an invoice create (reuse the
/// customer's latest row when nothing changed, else insert a fresh one) and
/// its id is stored on the repair as `fixed_measurement_id`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairMeasurementFixInput {
    pub measurement: crate::features::customers::types::CreateMeasurementInput,
}

/// One repair with the garment/customer context a global tracking page needs —
/// the shape `GET /repairs` and every repair write return. Flat on purpose: the page filters and
/// sorts without joining client-side.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RepairListItem {
    pub id: Uuid,
    /// Set when the garment is a tailored order; a premade product carries
    /// `product_item_id` instead.
    pub order_id: Option<Uuid>,
    pub order_number: Option<i64>,
    pub product_item_id: Option<Uuid>,
    /// The sale the garment came from.
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    pub repair_invoice_id: Uuid,
    pub repair_invoice_number: i64,
    /// The invoice the ready-for-pickup notice is sent under (see the
    /// `repair_garments` view).
    pub pickup_invoice_id: Uuid,
    pub customer_id: Uuid,
    pub customer_name: String,
    pub customer_mobile: String,
    /// What is being repaired: an order's fabric, or the product's name.
    pub garment: String,
    pub reason: String,
    pub reported_on: NaiveDate,
    pub charge: f64,
    pub invoice_total: f64,
    pub balance_due: f64,
    pub payment_status: String,
    pub status: String,
    pub completed_at: Option<DateTime<Utc>>,
    pub received_at: Option<DateTime<Utc>>,
    pub fixed_measurement_id: Option<Uuid>,
    pub notes: Option<String>,
}

/// The most orders one request can ask sheets for.
pub const MAX_SHEET_ORDERS: usize = 50;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OrderSheetsInput {
    pub order_ids: Vec<Uuid>,
}

/// Production sheets ready to print, and every order that is on them: all of a
/// customer's orders on an invoice are printed together, so there can be more
/// than were asked for.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderSheets {
    pub html: String,
    pub orders: Vec<SheetOrder>,
}

/// One order on a printed sheet, as it was when the sheet was rendered. Named
/// by its number, which survives an invoice edit where its id does not.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetOrder {
    pub order_number: i64,
    pub version: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordSheetPrintsInput {
    pub orders: Vec<SheetOrder>,
}

/// Orders that need no sheet, never printed or changed since, each with the
/// `sheetVersion` staff were shown.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DismissSheetsInput {
    pub orders: Vec<SheetOrder>,
}
