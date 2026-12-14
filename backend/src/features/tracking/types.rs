use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;

/// Where a garment is, as the customer sees it. Production has many staff
/// stages; the customer sees three.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Step {
    Booked,
    Stitching,
    Ready,
}

impl Step {
    /// 1-based position on the three-step tracker.
    pub fn position(self) -> u8 {
        match self {
            Self::Booked => 1,
            Self::Stitching => 2,
            Self::Ready => 3,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedOrder {
    pub order_number: i64,
    /// The fabric the garment is cut from; the order number alone means
    /// little to a customer with several garments on one invoice.
    pub garment: String,
    pub step: Step,
    pub step_position: u8,
    pub collected: bool,
    pub ready_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceTracking {
    pub invoice_reference: String,
    pub invoice_date: DateTime<Utc>,
    pub target_date: Option<NaiveDate>,
    /// `pickup` or `delivery`.
    pub collection_method: String,
    pub pickup_location: Option<String>,
    pub orders: Vec<TrackedOrder>,
}
