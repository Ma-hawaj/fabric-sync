use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::features::customers::types::CreateMeasurementInput;

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CollectionMethod {
    Delivery,
    #[default]
    Pickup,
}

impl CollectionMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Delivery => "delivery",
            Self::Pickup => "pickup",
        }
    }
}

// Deliberately not tied to a specific currency code — a flat amount in
// whatever the business currency is, or a percentage of the subtotal.
#[derive(Clone, Copy, Debug, Deserialize)]
pub enum DiscountUnit {
    #[serde(rename = "amount")]
    Amount,
    #[serde(rename = "percent")]
    Percent,
}

impl DiscountUnit {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Amount => "amount",
            Self::Percent => "percent",
        }
    }
}

// How a payment was actually made. An invoice is settled through any number
// of payments — advances at creation, per-pickup payments as orders are
// collected, till payments in between — each recording its own `PaymentType`
// as a row in `invoice_payments`.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PaymentType {
    Benefit,
    Cash,
    Card,
    Coupon,
}

impl PaymentType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Benefit => "benefit",
            Self::Cash => "cash",
            Self::Card => "card",
            Self::Coupon => "coupon",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MaterialSource {
    #[default]
    Shop,
    Customer,
    Unknown,
}

impl MaterialSource {
    /// Return the database representation, including imported unknown fabric.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Shop => "shop",
            Self::Customer => "customer",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOrderInput {
    #[serde(default)]
    pub original_order_id: Option<Uuid>,
    #[serde(default)]
    pub is_urgent: bool,
    #[serde(skip_deserializing)]
    pub urgent_charge: f64,
    #[serde(default)]
    pub material_source: MaterialSource,
    pub material_id: Option<Uuid>,
    pub customer_material_description: Option<String>,
    // Tailoring base staff agreed for customer-supplied fabric. Omitted, the
    // configured CUSTOMER_MATERIAL_BASE_PRICE applies; ignored for shop fabric.
    #[serde(default)]
    pub customer_material_base_price: Option<f64>,
    pub material_amount: f64,
    // Stock source and production are independent. Customer fabric has no stock source.
    #[serde(default)]
    pub material_location_id: Option<Uuid>,
    // Stored as orders.production_branch_id for production and pickup transfers.
    pub production_location_id: Uuid,
    // Resolved by the service, never accepted from a client.
    #[serde(skip_deserializing)]
    pub base_price: f64,
    #[serde(skip_deserializing)]
    pub price: f64,
    pub thobe_type: Option<String>,
    pub f_pocket: Option<String>,
    pub s_pocket: Option<String>,
    pub collar: Option<String>,
    pub sleeve: Option<String>,
    pub patti: Option<String>,
    pub emd: Option<String>,
    pub more_details: Option<String>,
    /// The same design cut from several materials: every order of the group
    /// carries the same id and the same design slots. Stored as-is, so an
    /// edit form shows the group again.
    #[serde(default)]
    pub design_group: Option<Uuid>,
    /// Ties this garment to the entry in `packages` with the same key.
    #[serde(default)]
    pub package_key: Option<String>,
    // Resolved by the service: which entry of `packages` that key named.
    #[serde(skip_deserializing)]
    pub package_index: Option<usize>,
}

/// A retail line: a product sold as-is. Unlike an order it has no measurement
/// and no material behind it, which is why it lands in `invoice_items` rather
/// than `orders`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProductLineInput {
    #[serde(default)]
    pub original_item_id: Option<Uuid>,
    pub product_id: Uuid,
    pub quantity: f64,
    // Snapshot of the product's list price at the time of sale; the client
    // prefills it from the catalog, but staff can override it per line.
    pub unit_price: f64,
    // Which location the stock comes off — product_stock is per-location, so a
    // sale has to name one.
    pub branch_id: Uuid,
    // Both set only on the lines the service expands a package into: its share
    // of the package price is the line total, whatever `unit_price` rounds to.
    #[serde(skip_deserializing)]
    pub package_index: Option<usize>,
    #[serde(skip_deserializing)]
    pub share_total: Option<f64>,
    /// On a packaged line chosen for an "any variant of" item: its family.
    #[serde(skip_deserializing)]
    pub package_family_id: Option<Uuid>,
}

/// A catalog package being sold. Its products are expanded by the server; its
/// garments are ordinary orders carrying the same `key`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePackageLineInput {
    pub key: String,
    /// Set on an edit to keep the package as it was sold, price and contents.
    #[serde(default)]
    pub original_package_id: Option<Uuid>,
    pub package_id: Uuid,
    /// Where products that name no location of their own come off.
    #[serde(default)]
    pub branch_id: Option<Uuid>,
    /// Where each of the package's exact products comes off.
    #[serde(default)]
    pub products: Vec<PackageProductSourceInput>,
    /// The variants chosen for the package's "any variant of" items. Each
    /// item's chosen quantities add up to its quantity. A kept package may
    /// leave an item out to keep the variants it was sold as.
    #[serde(default)]
    pub choices: Vec<PackageChoiceInput>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageProductSourceInput {
    pub product_id: Uuid,
    pub branch_id: Uuid,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageChoiceInput {
    pub family_id: Uuid,
    pub product_id: Uuid,
    pub quantity: f64,
    /// Where these pieces come off.
    #[serde(default)]
    pub branch_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMaterialLineInput {
    #[serde(default)]
    pub original_item_id: Option<Uuid>,
    pub material_id: Uuid,
    pub branch_id: Uuid,
    pub quantity: f64,
    /// The VAT-inclusive price of the whole quantity, not of one unit. The
    /// stored unit price is only derived from it.
    pub line_total: f64,
}

/// A gift card sold on this invoice. Selling stored value is not a taxable
/// supply — VAT is charged when the card is spent — so the amount is added to
/// the total outside the VAT base.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateGiftCardLineInput {
    #[serde(default)]
    pub code: String,
    pub amount: f64,
    #[serde(default)]
    pub bought_for: Option<String>,
    #[serde(default)]
    pub recipient_phone: String,
    #[serde(default)]
    pub expires_on: Option<NaiveDate>,
}

/// A gift card spent on this invoice. Tender rather than a discount, so it
/// does not change `total_price`. Its value was taxed at issue and is excluded
/// from the new VAT base after the issuance record has been verified.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GiftCardRedemptionInput {
    pub code: String,
    pub amount: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCustomerInput {
    pub name: String,
    pub mobile_no: String,
    pub address: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceCustomerInput {
    // Exactly one of these two must be set: reference an existing customer or
    // create a new one as part of the invoice.
    #[serde(default)]
    pub existing_customer_id: Option<Uuid>,
    #[serde(default)]
    pub new_customer: Option<NewCustomerInput>,
    // Orders reference an immutable measurement snapshot. Unchanged values
    // may reuse an existing record; changed values append a new one.
    pub measurement: CreateMeasurementInput,
    pub orders: Vec<CreateOrderInput>,
}

/// One payment in a list taken together: the advances collected with a new
/// invoice, or the split tender taken at a collection. It carries no
/// `order_id` — a pickup's order comes from the endpoint's path.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePaymentInput {
    pub amount: f64,
    pub payment_type: PaymentType,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateInvoiceInput {
    #[serde(default)]
    pub expected_delivery_charge: Option<f64>,
    // Server-resolved: a client cannot choose the fee being charged.
    #[serde(skip)]
    pub delivery_charge: f64,
    pub expected_vat_rate: f64,
    #[serde(default)]
    pub collection_method: CollectionMethod,
    /// When the garment is promised for. Required when any order is urgent,
    /// optional otherwise, and staff-editable — this is what the form's
    /// date picker writes. The invoice's own date
    /// (`invoice_date`) is server-set at creation and never taken from input.
    #[serde(default)]
    pub target_date: Option<NaiveDate>,
    #[serde(default)]
    pub branch_id: Option<Uuid>,
    #[serde(default)]
    pub issuing_branch_id: Option<Uuid>,
    #[serde(default)]
    pub discount: f64,
    pub discount_unit: DiscountUnit,
    // Payments taken up front, in the order they were taken. May be empty;
    // the sum must not exceed what the invoice charges (validated in
    // service.rs).
    #[serde(default)]
    pub payments: Vec<CreatePaymentInput>,
    // A tailoring invoice finds its customer through its orders; a sale of only
    // products or gift cards has none to go through, so the buyer is named
    // directly here instead.
    #[serde(default)]
    pub customer_id: Option<Uuid>,
    /// A buyer created with the invoice, in place of `customer_id` — so a
    /// retail sale to someone not yet on file still has a customer to send
    /// the invoice to. At most one of the two; resolved into `customer_id`
    /// inside the save's transaction.
    #[serde(default)]
    pub new_customer: Option<NewCustomerInput>,
    // Defaulted rather than required: an invoice may now consist entirely of
    // products or gift cards, with no customer block at all.
    #[serde(default)]
    pub customers: Vec<InvoiceCustomerInput>,
    #[serde(default)]
    pub packages: Vec<CreatePackageLineInput>,
    #[serde(default)]
    pub products: Vec<CreateProductLineInput>,
    #[serde(default)]
    pub materials: Vec<CreateMaterialLineInput>,
    #[serde(default)]
    pub gift_cards: Vec<CreateGiftCardLineInput>,
    #[serde(default)]
    pub gift_card_redemptions: Vec<GiftCardRedemptionInput>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuedGiftCard {
    pub id: Uuid,
    pub code: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedInvoice {
    pub id: Uuid,
    pub total_price: f64,
    // Echoed back so the client can confirm how much gift card tender was
    // actually applied against the total.
    pub gift_card_redeemed: f64,
    /// Cards sold on this invoice, ready for recipient/image preview after save.
    pub gift_cards: Vec<IssuedGiftCard>,
}

/// One tailoring line as it was entered, not as it prints: ids rather than
/// names, so the edit form can put every picker back the way it was.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditOrder {
    pub original_order_id: Uuid,
    /// The `InvoiceEditPackage.key` this garment was sold in, if any.
    pub package_key: Option<Uuid>,
    pub is_urgent: bool,
    pub base_price: f64,
    pub urgent_charge: f64,
    pub material_source: String,
    pub material_id: Option<Uuid>,
    pub customer_material_description: Option<String>,
    pub material_name: String,
    /// The unit the availability hint prints ("Available: X meters").
    pub material_unit: String,
    pub material_amount: f64,
    pub production_location_id: Option<Uuid>,
    pub production_location_name: Option<String>,
    pub material_location_id: Option<Uuid>,
    pub material_location_name: Option<String>,
    /// Live stock at the material source, so the edit form can seed the
    /// "Material from" picker without a second query. Informational only — the
    /// guarded decrement on save is what actually enforces availability.
    pub stock_quantity: Option<f64>,
    pub price: f64,
    pub thobe_type: Option<String>,
    pub f_pocket: Option<String>,
    pub s_pocket: Option<String>,
    pub collar: Option<String>,
    pub sleeve: Option<String>,
    pub patti: Option<String>,
    pub emd: Option<String>,
    pub more_details: Option<String>,
    pub design_group: Option<Uuid>,
}

/// One customer block as it was entered: the measurement snapshot behind the
/// block plus the orders cut to it. `measurement_id` identifies the immutable
/// snapshot; editing measurements creates another record.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditCustomer {
    pub existing_customer_id: Uuid,
    pub customer_number: i64,
    pub customer_name: String,
    pub customer_mobile_no: String,
    pub customer_address: Option<String>,
    pub measurement_id: Option<Uuid>,
    pub measurement: CreateMeasurementInput,
    pub orders: Vec<InvoiceEditOrder>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditProductLine {
    pub original_item_id: Uuid,
    pub product_id: Option<Uuid>,
    pub product_name: String,
    pub quantity: f64,
    pub unit_price: f64,
    pub branch_id: Option<Uuid>,
    pub branch_name: Option<String>,
    /// Live stock at that branch, for the same reason as the order's.
    pub stock_quantity: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditPackageProduct {
    pub product_id: Uuid,
    pub name: String,
    pub quantity: f64,
    /// The share of the package price this line was sold at.
    #[serde(default)]
    pub share_total: f64,
    /// Set when the line was chosen for an "any variant of" item.
    #[serde(default)]
    pub family_id: Option<Uuid>,
    /// Where it came off the shelf.
    #[serde(default)]
    pub branch_id: Option<Uuid>,
    #[serde(default)]
    pub branch_name: Option<String>,
}

/// An "any variant of" item of a sold package, with the variants an edit may
/// swap to: those still sold, plus any already on the invoice.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditPackageFamily {
    pub family_id: Uuid,
    pub name: String,
    pub variants: Vec<crate::features::packages::types::PackageVariant>,
}

/// A package as it was sold, so the edit form can put it back.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditPackage {
    pub key: Uuid,
    pub original_package_id: Uuid,
    pub package_id: Uuid,
    pub name: String,
    pub price: f64,
    pub thobe_count: i64,
    pub products: Vec<InvoiceEditPackageProduct>,
    #[serde(default)]
    pub families: Vec<InvoiceEditPackageFamily>,
    pub min_fabric_price: Option<f64>,
    pub max_fabric_price: Option<f64>,
    /// The fabrics already cut for it, selectable whatever they cost now.
    pub kept_material_ids: Vec<Uuid>,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditMaterialLine {
    pub original_item_id: Uuid,
    pub material_id: Option<Uuid>,
    pub material_name: String,
    pub unit: String,
    pub branch_id: Option<Uuid>,
    pub branch_name: Option<String>,
    pub quantity: f64,
    pub line_total: f64,
    pub stock_quantity: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditGiftCardLine {
    pub code: String,
    pub amount: f64,
    pub bought_for: Option<String>,
    pub recipient_phone: Option<String>,
    pub expires_on: Option<NaiveDate>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEditRedemption {
    pub code: String,
    pub amount: f64,
    pub taxed_at_issue: bool,
}

/// One row of the payments ledger, newest last. `payment_type` is null only
/// on legacy rows imported without a recorded method.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InvoicePayment {
    pub id: Uuid,
    pub amount: f64,
    pub payment_type: Option<String>,
    pub paid_at: DateTime<Utc>,
    pub order_id: Option<Uuid>,
    pub recorded_by: Option<String>,
    /// The branch that took the money, which may not be the invoice's.
    pub branch_id: Option<Uuid>,
    pub branch_name: Option<String>,
}

/// Shape of `GET /invoices/:id/edit`: the invoice as input values rather than
/// as a printed document. `GET /invoices/:id` keeps serving the display shape
/// — names without ids — which is why this is a separate type and endpoint.
///
/// An invoice with payments cannot be edited at all (see
/// service::update_invoice), so `payments` is informational here: the form
/// maps it back to its `payments` input only when it is empty.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEdit {
    pub delivery_charge: f64,
    pub issuing_branch_id: Option<Uuid>,
    pub issuing_branch_name: Option<String>,
    pub vat_rate: f64,
    pub urgent_charge: f64,
    pub collection_method: String,
    pub id: Uuid,
    /// Sequential and human-readable, unlike `id` — for the edit page title.
    pub invoice_number: i64,
    pub date: DateTime<Utc>,
    /// The promised delivery date, if one was set. Editable, unlike `date`.
    pub target_date: Option<NaiveDate>,
    pub branch_id: Option<Uuid>,
    pub branch_name: Option<String>,
    pub discount: f64,
    pub discount_unit: String,
    pub payments: Vec<InvoicePayment>,
    pub customer_id: Option<Uuid>,
    /// The retail buyer's name, for the edit history; the form reads the
    /// buyer by `customer_id`.
    #[serde(skip)]
    pub buyer_name: Option<String>,
    pub customers: Vec<InvoiceEditCustomer>,
    pub packages: Vec<InvoiceEditPackage>,
    pub products: Vec<InvoiceEditProductLine>,
    pub materials: Vec<InvoiceEditMaterialLine>,
    pub gift_cards: Vec<InvoiceEditGiftCardLine>,
    pub gift_card_redemptions: Vec<InvoiceEditRedemption>,
}

// One row of GET /invoices. Deserialize is only used to decode the
// SQL-built JSON aggregate in repository.rs, whose keys are already
// camelCase, so a single symmetric rename_all works.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceListCustomer {
    #[serde(default)]
    pub customer_id: Option<Uuid>,
    /// Shown as `C-<n>`; what the Customer ID filter matches on.
    #[serde(default)]
    pub customer_number: Option<i64>,
    pub name: String,
    pub mobile_no: String,
}

/// Body for `POST /invoices/:id/collect` — marks every order on the invoice
/// collected and settles the remaining balance in one action, for when the
/// customer collects everything (and pays) at once rather than picking up
/// order lines individually (see features::orders::collect_order). `payments`
/// may split the balance over several methods and must add up to exactly it;
/// it is empty when nothing is left to pay.
///
/// Unknown fields are refused so a client still sending the old single
/// `paymentType` gets an error rather than having its payment ignored.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CollectInvoiceInput {
    #[serde(default)]
    pub payments: Vec<CreatePaymentInput>,
    /// Whose drawer the money goes through. Omitted, the invoice's own branch.
    #[serde(default)]
    pub branch_id: Option<Uuid>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectedInvoice {
    pub id: Uuid,
    pub payment_status: String,
    pub amount_paid: f64,
    pub balance_due: f64,
    pub payment_method: Option<String>,
    /// Goods receipt, separate from money: true once no order on the invoice
    /// is still pending collection. Always true from the bulk-collect call,
    /// which marks every pending order.
    pub collected: bool,
}

/// Body for `POST /invoices/:id/payments` — a till payment not tied to
/// collecting anything: an extra advance, or the remainder paid after every
/// order was already collected. `order_id` attributes it to a pickup when it
/// was taken at one; it must belong to this invoice.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordPaymentInput {
    pub request_id: Uuid,
    pub amount: f64,
    pub payment_type: PaymentType,
    #[serde(default)]
    pub order_id: Option<Uuid>,
    /// Whose drawer the money goes through. Omitted, the invoice's own branch.
    /// Left out of the request hash when absent, so older retries still match.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_id: Option<Uuid>,
}

/// The invoice's money state after a payment landed. Returned alongside the
/// recorded payment so the client can update its balances without refetching.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentSummary {
    pub payment_status: String,
    pub amount_paid: f64,
    pub balance_due: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedPayment {
    pub payment: InvoicePayment,
    pub summary: PaymentSummary,
}

/// A manager's correction to a recorded payment: a new amount, method or
/// branch, or several of them. The reason is required and kept in the payment's audit trail.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorrectPaymentInput {
    #[serde(default)]
    pub amount: Option<f64>,
    #[serde(default)]
    pub payment_type: Option<PaymentType>,
    #[serde(default)]
    pub branch_id: Option<Uuid>,
    pub reason: String,
}

/// A manager's removal of a payment recorded by mistake (a duplicate, or a
/// payment entered on the wrong invoice).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovePaymentInput {
    pub reason: String,
}

/// The corrected payment (absent after a removal) and the invoice's balance
/// afterwards, so the client can update without refetching.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorrectedPayment {
    pub payment: Option<InvoicePayment>,
    pub summary: PaymentSummary,
}

/// One row of `invoice_payment_corrections`, read for the invoice history.
#[derive(Clone, Debug)]
pub struct PaymentCorrectionRecord {
    pub id: Uuid,
    pub payment_id: Uuid,
    pub action: String,
    pub amount_before: f64,
    pub amount_after: Option<f64>,
    pub payment_type_before: Option<String>,
    pub payment_type_after: Option<String>,
    pub branch_before: Option<String>,
    pub branch_after: Option<String>,
    pub reason: String,
    pub actor: String,
    pub occurred_at: DateTime<Utc>,
    /// The corrected payment as it was first taken: when, at which pickup
    /// and by whom. A correction never changes these on the ledger row, and
    /// they let the history show a removed payment where it happened.
    pub paid_at: DateTime<Utc>,
    pub order_id: Option<Uuid>,
    pub recorded_by: Option<String>,
}

/// A person named on the invoice — the buyer, or the customer a tailoring
/// line was measured for.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceParty {
    /// The `customers` row this party is, so the app can link to the
    /// customer's page. `None` only where a party isn't a stored customer
    /// (document fixtures).
    pub customer_id: Option<Uuid>,
    /// The customer's readable number, shown as `C-<n>`. `None` as above.
    pub customer_number: Option<i64>,
    pub name: String,
    pub mobile_no: String,
    pub address: Option<String>,
}

/// The printed identity of an invoice. Sales and repairs are numbered
/// separately, so the prefix is what tells `INV-5` and `REP-5` apart.
pub fn reference(kind: &str, number: i64) -> String {
    let prefix = if kind == "repair" { "REP" } else { "INV" };
    format!("{prefix}-{number}")
}

/// What kind of line this is. Tailoring orders and `invoice_items` rows are
/// two different tables with two different shapes, but a printed invoice lists
/// them in one table, so they are flattened into a single line type here and
/// keep only this tag to distinguish them.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InvoiceLineKind {
    Order,
    Product,
    Material,
    GiftCard,
    /// A repair charge recorded as a separate invoice (kind='repair').
    Repair,
}

/// One printed line. `quantity` is metres of material for an order and a unit
/// count for a product; `unit` says which.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceDetailLine {
    pub is_urgent: bool,
    /// VAT-inclusive urgency charge for this tailoring order; zero for retail.
    pub urgent_charge: f64,
    pub kind: InvoiceLineKind,
    /// Only set for an `Order` line — lets the frontend link straight to that
    /// order's tracking. `None` for a product or gift card line, which has no
    /// corresponding `orders` row.
    pub order_id: Option<Uuid>,
    /// Only set for a `Product` line: what a repair of it names.
    pub item_id: Option<Uuid>,
    /// The `InvoiceDetail.packages` entry this line was sold in.
    pub package_id: Option<Uuid>,
    pub description: String,
    /// The made-to-measure specification (thobe type, collar, sleeve…),
    /// already joined into one human-readable string. `None` for retail lines.
    pub detail: Option<String>,
    /// Who the garment is for. An invoice can carry orders for several
    /// customers, so the line names its own rather than relying on a header.
    pub customer: Option<InvoiceParty>,
    pub quantity: f64,
    pub unit: Option<String>,
    pub unit_price: f64,
    pub line_total: f64,
    /// Merchandise and paid single-purpose voucher sales are taxable.
    pub taxable: bool,
    /// The raw design choices the order line was created with, so the printed
    /// document can render one chip per slot. Skipped from the REST payload —
    /// the app UI reads `detail`; only the HTML document wants the values
    /// broken out per slot. `None` for a retail line, which has none.
    #[serde(skip)]
    pub design_values: Option<OrderDesignValues>,
}

/// A package on the invoice, at the price it was sold for. Its lines still
/// carry their shares, which is what returns credit.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceDetailPackage {
    pub id: Uuid,
    pub name: String,
    pub price: f64,
}

/// One order line's per-slot design values as stored in `orders`. Kept
/// separate from `detail` (one pre-joined string for the REST payload) because
/// the printed invoice shows each choice as its own chip, and nothing the
/// document needs should be re-derived from a string.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderDesignValues {
    pub thobe_type: Option<String>,
    pub collar: Option<String>,
    pub sleeve: Option<String>,
    pub f_pocket: Option<String>,
    pub s_pocket: Option<String>,
    pub patti: Option<String>,
    pub emd: Option<String>,
    /// The free-text line note. Not a design slot; printed beneath the chips.
    pub more_details: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceRedemptionLine {
    pub code: String,
    pub amount: f64,
}

/// The arithmetic behind `invoices.total_price`, spelled out. The table stores
/// only the final total, the discount and its unit, so everything between the
/// line items and the total has to be derived — see service::breakdown, which
/// is shared with the create path so the printed figures and the stored total
/// can't drift apart.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceTotalsBreakdown {
    pub delivery_charge: f64,
    /// Value already taxed when the single-purpose vouchers were issued.
    pub prepaid_amount: f64,
    /// Merchandise sales excluding VAT, voucher funding and return credits.
    pub sales_amount: f64,
    pub urgent_charge: f64,
    pub subtotal: f64,
    pub discount: f64,
    pub discount_unit: String,
    pub discount_amount: f64,
    pub taxable: f64,
    pub vat_rate: f64,
    pub vat: f64,
    pub gift_card_sales: f64,
    pub total: f64,
    pub gift_card_redeemed: f64,
    pub amount_paid: f64,
    pub amount_credited: f64,
    pub cash_refunded: f64,
    pub gift_card_refunded: f64,
    pub net_total: f64,
    pub net_amount_paid: f64,
    pub net_gift_card_redeemed: f64,
    pub refund_due: f64,
    /// What the customer still owes: the total less everything already
    /// settled, whether in cash or in gift card tender.
    pub balance_due: f64,
}

/// The invoice row itself, before the lines and totals are assembled onto it.
/// Internal to the read path — the repository returns this, the service turns
/// it into an `InvoiceDetail`. `payment_status`, `amount_paid` and
/// `payment_method` are derived from the payments ledger in the query, since
/// the table no longer stores them.
#[derive(Clone, Debug)]
pub struct InvoiceRecord {
    pub kind: String,
    pub delivery_charge: f64,
    pub issuing_branch_name: Option<String>,
    pub vat_rate: f64,
    pub taxable_amount: f64,
    pub vat_amount: f64,
    pub created_by: Option<String>,
    pub urgent_charge: f64,
    pub collection_method: String,
    pub id: Uuid,
    pub invoice_number: i64,
    /// Server-set at creation, with the time of day — never taken from input.
    pub date: DateTime<Utc>,
    /// When the garment is promised for, if one was set. Staff-editable,
    /// unlike `date`.
    pub target_date: Option<NaiveDate>,
    pub created_at: DateTime<Utc>,
    pub branch_name: Option<String>,
    pub buyer: Option<InvoiceParty>,
    pub discount: f64,
    pub discount_unit: String,
    pub payment_status: String,
    pub total_price: f64,
    pub amount_paid: f64,
    pub payment_method: Option<String>,
    /// Goods receipt, separate from money: true once no order on the invoice
    /// is still pending collection.
    pub collected: bool,
    /// Tailoring garments only; retail products and gift cards are excluded.
    pub order_count: i64,
    pub collected_order_count: i64,
    /// The latest collection time across the invoice's tailoring lines,
    /// derived as MAX(orders.collected_at). Null until the first order is
    /// collected (and on retail-only invoices, which have no orders).
    pub last_collected_at: Option<DateTime<Utc>>,
    pub gift_card_redeemed: f64,
    pub amount_credited: f64,
    pub cash_refunded: f64,
    pub gift_card_refunded: f64,
    pub net_total: f64,
    pub net_amount_paid: f64,
    pub net_gift_card_redeemed: f64,
    pub balance_due: f64,
    pub refund_due: f64,
    pub has_adjustments: bool,
}

/// Shape of `GET /invoices/:id`, and the context the invoice document template
/// renders from.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceDetail {
    pub kind: String,
    pub document_kind: String,
    pub issuing_branch_name: Option<String>,
    pub created_by: Option<String>,
    #[serde(flatten)]
    pub readiness: crate::features::orders::readiness::Summary,
    pub collection_method: String,
    pub id: Uuid,
    /// Sequential and human-readable, unlike `id`. Formatted for display by
    /// the consumer, which is why it stays a number here.
    pub invoice_number: i64,
    pub date: DateTime<Utc>,
    /// The promised delivery date, if one was set — editable on the form.
    /// `date` above is the server-set creation date and is read-only.
    pub target_date: Option<NaiveDate>,
    pub created_at: DateTime<Utc>,
    pub branch_name: Option<String>,
    /// Named directly on a retail sale. A tailoring invoice leaves this unset
    /// and finds its customers through the lines instead.
    pub buyer: Option<InvoiceParty>,
    pub payment_status: String,
    /// The method of the most recent payment, for the document header. The
    /// full history is in `payments`.
    pub payment_method: Option<String>,
    /// Goods receipt, separate from money: true once no order on the invoice
    /// is still pending collection. The edit form and the collect actions
    /// both read this rather than inferring it from the payment status.
    pub collected: bool,
    /// Tailoring garments only; retail products and gift cards are excluded.
    pub order_count: i64,
    pub collected_order_count: i64,
    /// The latest collection time across the invoice's tailoring lines.
    /// Null until the first order is collected.
    pub last_collected_at: Option<DateTime<Utc>>,
    pub lines: Vec<InvoiceDetailLine>,
    pub packages: Vec<InvoiceDetailPackage>,
    pub redemptions: Vec<InvoiceRedemptionLine>,
    pub payments: Vec<InvoicePayment>,
    pub has_adjustments: bool,
    pub totals: InvoiceTotalsBreakdown,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceListItem {
    /// `sale` or `repair`: a repair is billed on its own invoice.
    pub kind: String,
    pub document_kind: String,
    pub sales_amount: f64,
    pub created_by: Option<String>,
    #[sqlx(flatten)]
    #[serde(flatten)]
    pub readiness: crate::features::orders::readiness::Summary,
    pub urgent_charge: f64,
    pub collection_method: String,
    pub id: Uuid,
    /// The human-readable invoice identity shown as `INV-###` in the UI.
    pub invoice_number: i64,
    #[sqlx(rename = "invoice_date")]
    pub date: DateTime<Utc>,
    pub target_date: Option<NaiveDate>,
    #[sqlx(json)]
    pub customers: Vec<InvoiceListCustomer>,
    pub item_count: i64,
    #[sqlx(json)]
    pub materials: Vec<String>,
    /// Original invoice total; credits and payouts never rewrite this value.
    pub total_price: f64,
    /// Original sale total, less separately recorded credits.
    pub net_total: f64,
    pub amount_credited: f64,
    pub amount_refunded: f64,
    pub refund_due: f64,
    pub payment_status: String,
    /// External payments less external refunds; gift card tender is separate.
    pub amount_paid: f64,
    /// What the customer still owes after credits and refunded tender.
    pub balance_due: f64,
    /// The method of the most recent payment, backing the list's payment
    /// method column.
    pub payment_method: Option<String>,
    /// Goods receipt, separate from money: true once no order on the invoice
    /// is still pending collection. Backs the list's collection filter.
    pub collected: bool,
    /// Tailoring garments only; retail products and gift cards are excluded.
    pub order_count: i64,
    pub collected_order_count: i64,
    /// The latest collection time across the invoice's tailoring lines.
    /// Null until the first order is collected (and on retail-only invoices,
    /// which have no orders).
    pub last_collected_at: Option<DateTime<Utc>>,
    /// Gift card tender applied to this invoice. Not part of `amount_paid`:
    /// together they add up to `total_price` on a settled invoice.
    pub gift_card_redeemed: f64,
    /// Where the customer collects, taken from the invoice's branch. Null when
    /// the invoice names no branch.
    pub receiving_location: Option<String>,
    /// Distinct production locations across the invoice's tailoring lines
    /// (`orders.production_branch_id`), for the list's production filter. Empty
    /// on a retail-only invoice, which has no orders.
    #[sqlx(json)]
    pub production_locations: Vec<String>,
}

/// Persisted prices and their inputs, loaded under the invoice lock before rebuilding.
#[derive(Clone, Debug, sqlx::FromRow)]
pub struct SavedOrderPricing {
    pub id: Uuid,
    /// A packaged order's `price` is a share, not a catalog price to retain.
    pub invoice_package_id: Option<Uuid>,
    pub material_source: String,
    pub material_id: Option<Uuid>,
    pub material_amount: f64,
    pub is_urgent: bool,
    pub thobe_type: Option<String>,
    pub f_pocket: Option<String>,
    pub s_pocket: Option<String>,
    pub collar: Option<String>,
    pub sleeve: Option<String>,
    pub patti: Option<String>,
    pub emd: Option<String>,
    pub base_price: f64,
    pub price: f64,
    pub urgent_charge: f64,
}

#[cfg(test)]
mod tests {
    use super::PaymentType;

    #[test]
    fn coupon_payment_type_round_trips_as_lowercase() {
        let json = serde_json::to_string(&PaymentType::Coupon).unwrap();
        assert_eq!(json, "\"coupon\"");
        assert_eq!(
            serde_json::from_str::<PaymentType>(&json).unwrap().as_str(),
            "coupon"
        );
    }
}
