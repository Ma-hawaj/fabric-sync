use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportQuery {
    pub branch_id: Uuid,
    /// The business day; today when omitted.
    pub date: Option<NaiveDate>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusQuery {
    pub branch_id: Uuid,
}

/// One money or sales event of the day.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    /// `sale` or `repair`: each kind has its own number series.
    pub invoice_kind: String,
    pub occurred_at: DateTime<Utc>,
    /// `sale`, `credit`, `payment`, `refund` or `gift_card_redemption`.
    pub kind: String,
    /// Absent for sales and credits, and for a payment with no recorded method.
    pub method: Option<String>,
    pub amount: f64,
}

/// An [`Activity`] with the invoice figures only a sale carries.
pub struct ActivityRow {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    pub invoice_kind: String,
    pub occurred_at: DateTime<Utc>,
    pub kind: String,
    pub method: Option<String>,
    pub amount_cents: i64,
    pub taxable_cents: i64,
    pub vat_cents: i64,
    pub gift_sales_cents: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub invoice_count: usize,
    pub invoice_total: f64,
    pub taxable_amount: f64,
    pub vat_amount: f64,
    pub gift_card_sales: f64,
    pub credits: f64,
    pub gift_card_redemptions: f64,
    pub gift_card_refunds: f64,
    /// Payments with no recorded method, which no count can account for.
    pub unknown_method_count: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tender {
    /// `cash`, `benefit`, `card`, `coupon` or `unknown`.
    pub method: String,
    pub invoice_payments: f64,
    pub repair_payments: f64,
    pub refunds: f64,
    pub net: f64,
    pub expenses: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Opening {
    pub id: Uuid,
    pub amount: f64,
    pub notes: String,
    pub supersedes_id: Option<Uuid>,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by: String,
}

/// What the branch's last closing left in the drawer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarriedCash {
    pub date: NaiveDate,
    pub amount: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Expense {
    pub id: Uuid,
    pub amount: f64,
    pub payment_type: String,
    pub reason: String,
    pub paid_to: String,
    pub reference: String,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by: String,
    pub voided_at: Option<DateTime<Utc>>,
    pub voided_by: Option<String>,
    pub void_reason: Option<String>,
}

/// Everything a closing is judged against, and exactly what it freezes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Figures {
    pub opening: Option<Opening>,
    pub carried_cash: Option<CarriedCash>,
    pub expenses: Vec<Expense>,
    pub summary: Summary,
    pub tenders: Vec<Tender>,
    pub activity: Vec<Activity>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Counts {
    pub cash_added: f64,
    /// Taken out of the drawer to the bank or another branch.
    pub cash_removed: f64,
    /// Deposit slip or transfer reference for `cash_removed`.
    #[serde(default)]
    pub removal_reference: String,
    /// Left in the drawer after `cash_removed`.
    pub actual_cash: f64,
    pub actual_benefit: f64,
    pub actual_card: f64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComparisonLine {
    pub method: String,
    pub recorded: f64,
    pub expected: f64,
    pub actual: f64,
    pub difference: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub matched: bool,
    pub lines: Vec<ComparisonLine>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Closure {
    pub id: Uuid,
    pub late: bool,
    pub closed_at: DateTime<Utc>,
    pub closed_by: String,
    pub counts: Counts,
    pub comparison: Comparison,
    pub reopened_at: Option<DateTime<Utc>>,
    pub reopened_by: Option<String>,
    pub reopen_reason: Option<String>,
}

/// Something recorded, corrected or removed after the day was closed.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaterChange {
    pub before: Option<Activity>,
    pub after: Option<Activity>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub branch_id: Uuid,
    pub branch_name: String,
    pub date: NaiveDate,
    /// Today at the business, which decides whether `date` is late or future.
    pub business_date: NaiveDate,
    pub timezone: String,
    pub generated_at: DateTime<Utc>,
    /// Names the figures on screen, so a closing can't freeze unseen ones.
    pub fingerprint: String,
    #[serde(flatten)]
    pub figures: Figures,
    pub closure: Option<Closure>,
    pub later_changes: Vec<LaterChange>,
    /// The saved count against today's records, when later changes moved it.
    pub revised_comparison: Option<Comparison>,
    /// Earlier closings of this day that a manager reopened, oldest first.
    pub reopened: Vec<Closure>,
    /// Earlier days still waiting for a closing count, newest first.
    pub unclosed_dates: Vec<NaiveDate>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayStatus {
    pub branch_id: Uuid,
    pub branch_name: String,
    pub date: NaiveDate,
    pub require_opening: bool,
    pub opening_recorded: bool,
    pub closed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateSettingsInput {
    pub branch_id: Uuid,
    pub require_opening: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveOpeningInput {
    pub branch_id: Uuid,
    pub date: NaiveDate,
    pub amount: f64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CorrectOpeningInput {
    pub amount: f64,
    pub notes: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExpenseMethod {
    Cash,
    Benefit,
    Card,
}

impl ExpenseMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cash => "cash",
            Self::Benefit => "benefit",
            Self::Card => "card",
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordExpenseInput {
    pub request_id: Uuid,
    pub branch_id: Uuid,
    pub date: NaiveDate,
    pub amount: f64,
    pub payment_type: ExpenseMethod,
    pub reason: String,
    #[serde(default)]
    pub paid_to: String,
    #[serde(default)]
    pub reference: String,
}

/// Body for voiding an expense and for reopening a day.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReasonInput {
    pub reason: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloseDayInput {
    pub branch_id: Uuid,
    pub date: NaiveDate,
    pub fingerprint: String,
    pub counts: Counts,
}
