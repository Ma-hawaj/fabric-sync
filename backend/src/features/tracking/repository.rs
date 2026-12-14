use chrono::{DateTime, NaiveDate, Utc};
use sqlx::PgPool;
use uuid::Uuid;

/// The invoice's tracking token, created on first use. Every later call (a
/// resend, a re-prepared preview) returns the same token, so a link a
/// customer already has keeps working.
pub async fn token_for_invoice(db: &PgPool, invoice_id: Uuid) -> Result<String, sqlx::Error> {
    // The no-op update makes RETURNING yield the existing row on conflict.
    sqlx::query_scalar!(
        r#"
        INSERT INTO invoice_tracking_links (invoice_id)
        VALUES ($1)
        ON CONFLICT (invoice_id) DO UPDATE SET invoice_id = EXCLUDED.invoice_id
        RETURNING token
        "#,
        invoice_id,
    )
    .fetch_one(db)
    .await
}

pub struct TrackedInvoice {
    pub id: Uuid,
    pub kind: String,
    pub invoice_number: i64,
    pub invoice_date: DateTime<Utc>,
    pub target_date: Option<NaiveDate>,
    pub collection_method: String,
    pub pickup_location: Option<String>,
}

pub async fn invoice_by_token(
    db: &PgPool,
    token: &str,
) -> Result<Option<TrackedInvoice>, sqlx::Error> {
    sqlx::query_as!(
        TrackedInvoice,
        r#"
        SELECT i.id, i.kind, i.invoice_number, i.invoice_date, i.target_date,
               i.collection_method, b.name AS "pickup_location?"
        FROM invoice_tracking_links t
        JOIN invoices i ON i.id = t.invoice_id
        LEFT JOIN branch b ON b.id = i.branch_id
        WHERE t.token = $1
        "#,
        token,
    )
    .fetch_optional(db)
    .await
}
