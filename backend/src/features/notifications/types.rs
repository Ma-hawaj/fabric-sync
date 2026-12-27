use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Customer {
    pub id: Uuid,
    pub name: String,
    pub mobile_no: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    pub mobile: String,
    pub customers: Vec<Customer>,
    pub excluded_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    #[serde(default)]
    pub repair_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invoice_number: Option<i64>,
    /// `repair` for a repair invoice, which is numbered in its own series.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invoice_kind: Option<String>,
    /// Set on a pickup notice sent before every order was ready: it covers
    /// only the ready orders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub partial_readiness: Option<PartialReadiness>,
    pub source_hash: String,
    pub revision: i64,
    pub body: String,
    pub template_name: String,
    pub language: String,
    pub exclusions: Vec<Destination>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialReadiness {
    pub ready_order_count: i64,
    pub pending_order_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareInput {
    pub repair_id: Option<Uuid>,
    pub kind: String,
    pub request_id: Uuid,
    pub resend_of: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendInput {
    pub preview_version: Uuid,
    pub selected_mobiles: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddRecipientInput {
    pub preview_version: Uuid,
    pub mobile: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResendInput {
    pub request_id: Uuid,
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Recipient {
    pub id: Uuid,
    pub normalized_mobile: String,
    /// Empty for a number staff typed in for this send.
    #[sqlx(json)]
    pub customers: Value,
    pub selected: bool,
    pub status: String,
    pub error_message: Option<String>,
    pub sent_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, FromRow)]
pub struct NotificationRow {
    pub id: Uuid,
    pub invoice_id: Option<Uuid>,
    pub notification_request_id: Uuid,
    pub kind: String,
    pub state: String,
    pub source_hash: String,
    pub preview_version: Uuid,
    #[sqlx(json)]
    pub snapshot: Snapshot,
    pub artifact_id: Option<Uuid>,
    pub resend_of: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

impl NotificationRow {
    pub fn invoice_id(&self) -> Result<Uuid, crate::error::AppError> {
        self.invoice_id.ok_or_else(|| {
            crate::error::AppError::BadRequest(
                "Use the gift card preview and send endpoints for this notification.".into(),
            )
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub kind: String,
    pub state: String,
    pub preview_version: Uuid,
    pub snapshot: Snapshot,
    pub artifact_id: Option<Uuid>,
    pub recipients: Vec<Recipient>,
    pub created_at: DateTime<Utc>,
    pub can_send: bool,
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub id: Uuid,
    pub repair_id: Option<Uuid>,
    pub kind: String,
    pub state: String,
    pub created_at: DateTime<Utc>,
    pub send_count: i64,
    pub recipient_count: i64,
    pub queued_count: i64,
    pub accepted_count: i64,
    pub delivered_count: i64,
    pub failed_count: i64,
    pub uncertain_count: i64,
    pub cancelled_count: i64,
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AttentionRow {
    pub request_id: Uuid,
    pub entity_id: Uuid,
    pub reference: String,
    pub invoice_id: Option<Uuid>,
    pub invoice_number: Option<i64>,
    pub gift_card_id: Option<Uuid>,
    pub gift_card_code: Option<String>,
    pub repair_id: Option<Uuid>,
    pub order_id: Option<Uuid>,
    pub repair_reason: Option<String>,
    pub branch_name: Option<String>,
    #[sqlx(json)]
    pub customers: Value,
    pub kind: String,
    pub status: String,
    pub eligible: bool,
    pub needs_attention: bool,
    pub waiting_since: DateTime<Utc>,
    pub last_attempt_at: Option<DateTime<Utc>>,
    pub notification_id: Option<Uuid>,
    pub recipient_count: i64,
    pub queued_count: i64,
    pub accepted_count: i64,
    pub delivered_count: i64,
    pub failed_count: i64,
    pub uncertain_count: i64,
    pub cancelled_count: i64,
    #[sqlx(json)]
    pub recipients: Value,
    pub error_message: Option<String>,
    #[sqlx(json)]
    pub previous_version: Value,
    pub dismissed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct DocumentMetadata {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub filename: String,
    pub mime_type: String,
    pub sha256: String,
    pub byte_length: i64,
    pub created_at: DateTime<Utc>,
}
