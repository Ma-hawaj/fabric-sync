use super::types::*;
use crate::error::AppError;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

#[derive(serde::Serialize, sqlx::FromRow)]
pub struct RepairReadyContext {
    pub order_number: i64,
    pub invoice_number: i64,
    pub status: String,
    pub outcome: String,
    pub completed_at: Option<chrono::DateTime<chrono::Utc>>,
    pub balance: f64,
    pub branch_name: Option<String>,
    pub customer_id: Uuid,
    pub name: String,
    pub mobile_no: String,
    pub enabled: bool,
    pub measurement: Option<String>,
}

pub async fn repair_ready_context(
    db: &PgPool,
    invoice: Uuid,
    repair: Uuid,
) -> Result<RepairReadyContext, AppError> {
    sqlx::query_as(
        "SELECT o.order_number, i.invoice_number, r.status, oc.outcome, r.completed_at,
                COALESCE((SELECT balance_due::float8 FROM invoice_balances WHERE invoice_id = r.invoice_id), 0)::float8 AS balance,
                b.name AS branch_name, c.id AS customer_id, c.name, c.mobile_no,
                c.whatsapp_notifications_enabled AS enabled,
                readable_measurement_id(c.customer_number, m.measurement_number) AS measurement
         FROM order_repairs r
         JOIN orders o ON o.id = r.order_id
         JOIN order_outcomes oc ON oc.order_id = o.id
         JOIN invoices i ON i.id = o.invoice_id
         JOIN measurements m ON m.id = o.measurement_id
         JOIN customers c ON c.id = m.customer_id
         LEFT JOIN branch b ON b.id = i.branch_id
         WHERE r.id = $1 AND i.id = $2",
    )
    .bind(repair)
    .bind(invoice)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::NotFound("Repair not found on this invoice.".into()))
}

#[derive(sqlx::FromRow)]
pub struct ReadyCardCustomer {
    pub name: String,
    pub measurement: Option<String>,
}

pub async fn ready_card_customers(
    db: &PgPool,
    invoice_id: Uuid,
) -> Result<Vec<ReadyCardCustomer>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT name, measurement
          FROM (
                SELECT c.name AS name,
                       readable_measurement_id(c.customer_number, m.measurement_number) AS measurement
                  FROM orders o
                  JOIN measurements m ON m.id = o.measurement_id
                  JOIN customers c ON c.id = m.customer_id
                 WHERE o.invoice_id = $1
                UNION
                SELECT c.name, NULL::text
                  FROM invoices i
                  JOIN customers c ON c.id = i.customer_id
                 WHERE i.id = $1
               ) AS entries
         ORDER BY measurement NULLS FIRST, name
        "#,
    )
    .bind(invoice_id)
    .fetch_all(db)
    .await?)
}

pub async fn customers(db: &PgPool, invoice_id: Uuid) -> Result<Vec<Customer>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT DISTINCT c.id,
               c.name,
               c.mobile_no,
               c.whatsapp_notifications_enabled AS enabled
          FROM customers c
         WHERE c.id = (
                SELECT customer_id
                  FROM invoices
                 WHERE id = $1
               )
            OR EXISTS(
                SELECT 1
                  FROM orders o
                  JOIN measurements m
                    ON m.id = o.measurement_id
                 WHERE o.invoice_id = $1
                   AND m.customer_id = c.id
               )
         ORDER BY c.id
        "#,
    )
    .bind(invoice_id)
    .fetch_all(db)
    .await?)
}

pub async fn get(db: &PgPool, id: Uuid) -> Result<NotificationRow, AppError> {
    get_in(&mut *db.acquire().await?, id).await
}

pub async fn get_in(conn: &mut PgConnection, id: Uuid) -> Result<NotificationRow, AppError> {
    sqlx::query_as(
        r#"
        SELECT id,
               invoice_id,
               notification_request_id,
               kind,
               state,
               source_hash,
               preview_version,
               snapshot,
               artifact_id,
               resend_of,
               created_at
          FROM notifications
         WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(conn)
    .await?
    .ok_or_else(|| AppError::NotFound("Notification not found.".into()))
}

pub async fn recipients(db: &PgPool, id: Uuid) -> Result<Vec<Recipient>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT id,
               normalized_mobile,
               customers,
               selected,
               status,
               error_message,
               sent_at
          FROM notification_recipients
         WHERE notification_id = $1
         ORDER BY normalized_mobile
        "#,
    )
    .bind(id)
    .fetch_all(db)
    .await?)
}

pub async fn history(db: &PgPool, invoice_id: Uuid) -> Result<Vec<History>, AppError> {
    Ok(sqlx::query_as(
        r#"
        WITH versions AS (
            SELECT DISTINCT ON ((CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END), coalesce(snapshot->>'repairId', ''), notification_request_id, source_hash) id, kind, approved_at,
                   snapshot->>'repairId' AS repair_id,
                   count(*) OVER (PARTITION BY (CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END), coalesce(snapshot->>'repairId', ''), notification_request_id, source_hash) AS send_count,
                   first_value(kind) OVER (PARTITION BY (CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END), coalesce(snapshot->>'repairId', ''), notification_request_id, source_hash ORDER BY approved_at, id) AS original_kind
              FROM notifications
             WHERE invoice_id = $1 AND approved_at IS NOT NULL
             ORDER BY (CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END), coalesce(snapshot->>'repairId', ''), notification_request_id, source_hash, approved_at DESC, id DESC
        ), recent AS (
            SELECT id FROM versions
             ORDER BY approved_at DESC, id DESC
             LIMIT 100
        ), latest AS (
            SELECT DISTINCT ON ((CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END), coalesce(repair_id, '')) id FROM versions
             ORDER BY (CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END), coalesce(repair_id, ''), approved_at DESC, id DESC
        )
        SELECT n.id,
               (n.snapshot->>'repairId')::uuid AS repair_id,
               v.original_kind AS kind,
               n.state,
               n.approved_at AS created_at,
               v.send_count,
               count(r.id) FILTER (WHERE r.selected) AS recipient_count,
               count(r.id) FILTER (WHERE r.status IN ('queued','submitting')) AS queued_count,
               count(r.id) FILTER (WHERE r.status = 'accepted') AS accepted_count,
               count(r.id) FILTER (WHERE r.status IN ('delivered','read')) AS delivered_count,
               count(r.id) FILTER (WHERE r.status = 'failed') AS failed_count,
               count(r.id) FILTER (WHERE r.status = 'uncertain') AS uncertain_count,
               count(r.id) FILTER (WHERE r.selected AND r.status = 'cancelled') AS cancelled_count
          FROM notifications n
          JOIN versions v ON v.id = n.id
          LEFT JOIN notification_recipients r
            ON r.notification_id = n.id
         WHERE n.invoice_id = $1
           AND n.approved_at IS NOT NULL
           AND n.id IN (SELECT id FROM recent UNION SELECT id FROM latest)
         GROUP BY n.id, v.send_count, v.original_kind
         ORDER BY n.approved_at DESC, n.id DESC
        "#,
    )
    .bind(invoice_id)
    .fetch_all(db)
    .await?)
}

pub async fn revision(db: &PgPool, invoice_id: Uuid) -> Result<(i64, i64), AppError> {
    sqlx::query_as(
        r#"
        SELECT notification_revision,
               readiness_generation
          FROM invoices
         WHERE id = $1
        "#,
    )
    .bind(invoice_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::NotFound("Invoice not found.".into()))
}

/// The invoice's readiness status (`collected` once every active order has
/// been handed over). Read before and after a collection to spot the change.
pub async fn readiness_status(conn: &mut PgConnection, invoice: Uuid) -> Result<String, AppError> {
    Ok(
        sqlx::query_scalar("SELECT readiness_status FROM invoice_readiness WHERE invoice_id = $1")
            .bind(invoice)
            .fetch_one(conn)
            .await?,
    )
}

/// Records the "thank you for collecting" request when this collection is the
/// one that completed the invoice. Call in the collecting transaction, with the
/// status read before the orders were marked collected.
pub async fn request_if_newly_collected(
    conn: &mut PgConnection,
    invoice: Uuid,
    before: &str,
) -> Result<bool, AppError> {
    if before == "collected" || readiness_status(&mut *conn, invoice).await? != "collected" {
        return Ok(false);
    }
    request_notification(conn, invoice, "invoice_collected", None).await?;
    Ok(true)
}

/// Call only for a business action that requires a customer notification, in
/// the same transaction as that action. Imports and ordinary related edits do
/// not create work merely because they invalidate an old preview.
pub async fn request_notification(
    conn: &mut PgConnection,
    invoice: Uuid,
    kind: &str,
    repair: Option<Uuid>,
) -> Result<(), AppError> {
    sqlx::query("INSERT INTO notification_requests(invoice_id,kind,repair_id) VALUES($1,$2,$3)")
        .bind(invoice)
        .bind(kind)
        .bind(repair)
        .execute(conn)
        .await?;
    Ok(())
}

pub fn request_kind(kind: &str, repair: Option<Uuid>) -> &'static str {
    if repair.is_some() {
        "repair_ready"
    } else if kind == "invoice_ready" {
        "invoice_ready"
    } else if kind == "invoice_collected" {
        "invoice_collected"
    } else {
        "invoice"
    }
}

/// Which history a notification kind belongs to. Mirrors the SQL `CASE` used
/// by `history`, `sends` and `latest_approved`: document sends (created,
/// updated, manual resend) share one history, pickup and collection notices
/// each have their own.
pub fn kind_group(kind: &str) -> &'static str {
    match kind {
        "invoice_ready" => "ready",
        "invoice_collected" => "collected",
        _ => "document",
    }
}

/// When the invoice's last active order was collected.
pub async fn collected_at(
    db: &PgPool,
    invoice_id: Uuid,
) -> Result<Option<chrono::DateTime<chrono::Utc>>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT max(o.collected_at) FROM orders o
          WHERE o.invoice_id = $1 AND o.status = 'collected'
            AND NOT EXISTS (SELECT 1 FROM invoice_return_lines l WHERE l.order_id = o.id)",
    )
    .bind(invoice_id)
    .fetch_one(db)
    .await?)
}

pub async fn request_id(
    conn: &mut PgConnection,
    invoice: Uuid,
    kind: &str,
    repair: Option<Uuid>,
) -> Result<Option<Uuid>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM notification_requests WHERE invoice_id=$1 AND kind=$2 \
         AND repair_id IS NOT DISTINCT FROM $3 ORDER BY requested_at DESC,id DESC LIMIT 1",
    )
    .bind(invoice)
    .bind(kind)
    .bind(repair)
    .fetch_optional(conn)
    .await?)
}

pub async fn ensure_request(
    conn: &mut PgConnection,
    invoice: Uuid,
    kind: &str,
    repair: Option<Uuid>,
) -> Result<Uuid, AppError> {
    if let Some(id) = request_id(conn, invoice, kind, repair).await? {
        return Ok(id);
    }
    Ok(sqlx::query_scalar(
        "INSERT INTO notification_requests(invoice_id,kind,repair_id,origin) VALUES($1,$2,$3,'manual') RETURNING id",
    ).bind(invoice).bind(kind).bind(repair).fetch_one(conn).await?)
}

pub async fn request_gift_card(conn: &mut PgConnection, card: Uuid) -> Result<(), AppError> {
    sqlx::query("INSERT INTO notification_requests(kind,gift_card_id) VALUES('gift_card',$1)")
        .bind(card)
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn gift_card_request_id(
    conn: &mut PgConnection,
    card: Uuid,
) -> Result<Option<Uuid>, AppError> {
    Ok(sqlx::query_scalar("SELECT id FROM notification_requests WHERE gift_card_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 1")
        .bind(card).fetch_optional(conn).await?)
}

pub async fn ensure_gift_card_request(
    conn: &mut PgConnection,
    card: Uuid,
) -> Result<Uuid, AppError> {
    if let Some(id) = gift_card_request_id(conn, card).await? {
        return Ok(id);
    }
    Ok(sqlx::query_scalar("INSERT INTO notification_requests(kind,gift_card_id,origin) VALUES('gift_card',$1,'manual') RETURNING id")
        .bind(card).fetch_one(conn).await?)
}

pub async fn artifact_id(db: &PgPool, invoice: Uuid, hash: &str) -> Result<Option<Uuid>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM document_artifacts WHERE invoice_id=$1 AND source_hash=$2",
    )
    .bind(invoice)
    .bind(hash)
    .fetch_optional(db)
    .await?)
}

pub async fn store_artifact(
    db: &PgPool,
    invoice: Uuid,
    source_hash: &str,
    filename: &str,
    content_hash: &str,
    bytes: &[u8],
) -> Result<Uuid, AppError> {
    Ok(sqlx::query_scalar(
        r#"
        INSERT INTO document_artifacts(invoice_id,source_hash,filename,sha256,byte_length,content)
        VALUES($1,$2,$3,$4,$5,$6)
            ON CONFLICT(invoice_id,source_hash) DO UPDATE
           SET source_hash = EXCLUDED.source_hash RETURNING id
        "#,
    )
    .bind(invoice)
    .bind(source_hash)
    .bind(filename)
    .bind(content_hash)
    .bind(bytes.len() as i64)
    .bind(bytes)
    .fetch_one(db)
    .await?)
}

pub async fn artifact_content(
    db: &PgPool,
    id: Uuid,
) -> Result<(String, String, Vec<u8>), AppError> {
    sqlx::query_as(
        r#"
        SELECT filename,
               mime_type,
               content
          FROM document_artifacts
         WHERE id = $1 AND invoice_id IS NOT NULL
        "#,
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::NotFound("Document not found.".into()))
}

pub async fn artifact_metadata(db: &PgPool, id: Uuid) -> Result<DocumentMetadata, AppError> {
    sqlx::query_as(
        r#"
        SELECT id,
               invoice_id,
               filename,
               mime_type,
               sha256,
               byte_length,
               created_at
          FROM document_artifacts
         WHERE id = $1 AND invoice_id IS NOT NULL
        "#,
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::NotFound("Document not found.".into()))
}

pub async fn event(
    db: &PgPool,
    invoice: Uuid,
    key: &str,
) -> Result<Option<NotificationRow>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT id,
               invoice_id,
               notification_request_id,
               kind,
               state,
               source_hash,
               preview_version,
               snapshot,
               artifact_id,
               resend_of,
               created_at
          FROM notifications
         WHERE invoice_id = $1
           AND event_key = $2
           AND state IN ('draft','approved')
        "#,
    )
    .bind(invoice)
    .bind(key)
    .fetch_optional(db)
    .await?)
}

pub async fn lock_invoice(conn: &mut PgConnection, id: Uuid) -> Result<i64, AppError> {
    sqlx::query_scalar(
        r#"
        SELECT notification_revision
          FROM invoices
         WHERE id = $1
           FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_optional(conn)
    .await?
    .ok_or_else(|| AppError::NotFound("Invoice not found.".into()))
}

pub async fn belongs_to_invoice(
    conn: &mut PgConnection,
    id: Uuid,
    invoice: Uuid,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM notifications WHERE id=$1 AND invoice_id=$2 AND approved_at IS NOT NULL)",
    )
    .bind(id)
    .bind(invoice)
    .fetch_one(conn)
    .await?)
}

pub async fn latest_approved(
    conn: &mut PgConnection,
    invoice: Uuid,
    group: &str,
    original: Uuid,
) -> Result<Option<Uuid>, AppError> {
    Ok(sqlx::query_scalar(
        r#"
        SELECT id FROM notifications
         WHERE invoice_id = $1 AND approved_at IS NOT NULL
           AND (CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END) = $2
           AND snapshot->>'repairId' IS NOT DISTINCT FROM (
               SELECT snapshot->>'repairId' FROM notifications WHERE id = $3
           )
         ORDER BY approved_at DESC, id DESC
         LIMIT 1
        "#,
    )
    .bind(invoice)
    .bind(group)
    .bind(original)
    .fetch_optional(conn)
    .await?)
}

pub async fn lock_event(
    conn: &mut PgConnection,
    invoice: Uuid,
    key: &str,
) -> Result<Option<(Uuid, String)>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT id,
               source_hash
          FROM notifications
         WHERE invoice_id = $1
           AND event_key = $2
           AND state IN ('draft','approved')
           FOR UPDATE
        "#,
    )
    .bind(invoice)
    .bind(key)
    .fetch_optional(conn)
    .await?)
}

pub async fn approved_event(
    conn: &mut PgConnection,
    invoice: Uuid,
    key: &str,
) -> Result<Option<NotificationRow>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT id,
               invoice_id,
               notification_request_id,
               kind,
               state,
               source_hash,
               preview_version,
               snapshot,
               artifact_id,
               resend_of,
               created_at
          FROM notifications
         WHERE invoice_id = $1
           AND event_key = $2
           AND approved_at IS NOT NULL
        "#,
    )
    .bind(invoice)
    .bind(key)
    .fetch_optional(conn)
    .await?)
}

pub async fn lock_notification(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<(String, Uuid), AppError> {
    sqlx::query_as(
        r#"
        SELECT state,
               preview_version
          FROM notifications
         WHERE id = $1
           FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_optional(conn)
    .await?
    .ok_or_else(|| {
        AppError::Conflict("This preview was closed or expired. Prepare it again.".into())
    })
}

pub async fn mark_stale(conn: &mut PgConnection, id: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE notifications SET state='stale' WHERE id=$1 AND state IN ('draft','approved')",
    )
    .bind(id)
    .execute(&mut *conn)
    .await?;
    cancel_unstarted(conn, id).await
}

pub async fn request_has_approval(
    conn: &mut PgConnection,
    request: Uuid,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM notifications WHERE notification_request_id=$1 AND approved_at IS NOT NULL)")
        .bind(request).fetch_one(conn).await?)
}

pub struct NewSend<'a> {
    pub request: Uuid,
    pub kind: &'a str,
    pub event_key: &'a str,
    pub command: Option<Uuid>,
    pub snapshot: &'a Snapshot,
    pub artifact: Option<Uuid>,
    pub actor: &'a str,
    pub resend_of: Option<Uuid>,
}

pub async fn insert_send(conn: &mut PgConnection, send: NewSend<'_>) -> Result<Uuid, AppError> {
    Ok(sqlx::query_scalar(
        "INSERT INTO notifications(invoice_id,gift_card_id,kind,event_key,command_id,source_hash,preview_version,snapshot,artifact_id,created_by,resend_of,notification_request_id)
         SELECT invoice_id,gift_card_id,$2,$3,$4,$5,$6,$7,$8,$9,$10,id FROM notification_requests WHERE id=$1 RETURNING id"
    )
        .bind(send.request).bind(send.kind).bind(send.event_key).bind(send.command)
        .bind(&send.snapshot.source_hash).bind(Uuid::new_v4()).bind(sqlx::types::Json(send.snapshot))
        .bind(send.artifact).bind(send.actor).bind(send.resend_of)
        .fetch_one(conn).await?)
}

pub async fn insert_notification(
    conn: &mut PgConnection,
    input: &PrepareInput,
    request: Uuid,
    key: &str,
    snapshot: &Snapshot,
    artifact: Option<Uuid>,
    actor: &str,
) -> Result<Uuid, AppError> {
    insert_send(
        conn,
        NewSend {
            request,
            kind: &input.kind,
            event_key: key,
            command: None,
            snapshot,
            artifact,
            actor,
            resend_of: input.resend_of,
        },
    )
    .await
}

pub async fn lock_gift_card(conn: &mut PgConnection, id: Uuid) -> Result<(), AppError> {
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM gift_cards WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| AppError::NotFound("Gift card not found.".into()))?;
    Ok(())
}

pub async fn gift_card_send_by_command(
    conn: &mut PgConnection,
    command: Uuid,
) -> Result<Option<(Uuid, String)>, AppError> {
    Ok(sqlx::query_as("SELECT n.gift_card_id, CASE WHEN r.status='submitting' THEN 'sending' ELSE r.status END FROM notifications n JOIN notification_recipients r ON r.notification_id=n.id WHERE n.command_id=$1")
        .bind(command).fetch_optional(conn).await?)
}

pub async fn gift_card_pending(conn: &mut PgConnection, card: Uuid) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM notifications n JOIN notification_recipients r ON r.notification_id=n.id WHERE n.gift_card_id=$1 AND r.status IN ('queued','submitting'))")
        .bind(card).fetch_one(conn).await?)
}

pub async fn store_invoice_image(
    db: &PgPool,
    invoice: Uuid,
    source_hash: &str,
    filename: &str,
    sha256: &str,
    content: &[u8],
) -> Result<Uuid, AppError> {
    Ok(sqlx::query_scalar(
        r#"
        INSERT INTO document_artifacts(invoice_id,source_hash,filename,mime_type,sha256,byte_length,content)
        VALUES($1,$2,$3,'image/jpeg',$4,$5,$6)
            ON CONFLICT(invoice_id,source_hash) DO UPDATE
           SET source_hash = EXCLUDED.source_hash RETURNING id
        "#,
    )
    .bind(invoice)
    .bind(source_hash)
    .bind(filename)
    .bind(sha256)
    .bind(content.len() as i64)
    .bind(content)
    .fetch_one(db)
    .await?)
}

pub async fn store_image(
    conn: &mut PgConnection,
    card: Uuid,
    source_hash: &str,
    filename: &str,
    sha256: &str,
    content: &[u8],
) -> Result<Uuid, AppError> {
    // Each approval freezes its own image; retries reuse that attachment.
    Ok(sqlx::query_scalar("INSERT INTO document_artifacts(gift_card_id,source_hash,filename,mime_type,sha256,byte_length,content) VALUES($1,$2,$3,'image/jpeg',$4,$5,$6) RETURNING id")
        .bind(card).bind(source_hash).bind(filename).bind(sha256).bind(content.len() as i64).bind(content).fetch_one(conn).await?)
}

#[derive(sqlx::FromRow)]
pub struct Target {
    pub invoice_id: Option<Uuid>,
    pub gift_card_id: Option<Uuid>,
}

pub async fn lock_target(conn: &mut PgConnection, request: Uuid) -> Result<Target, AppError> {
    let target: Target =
        sqlx::query_as("SELECT invoice_id,gift_card_id FROM notification_requests WHERE id=$1")
            .bind(request)
            .fetch_one(&mut *conn)
            .await?;
    if let Some(invoice) = target.invoice_id {
        lock_invoice(conn, invoice).await?;
    } else if let Some(card) = target.gift_card_id {
        lock_gift_card(conn, card).await?;
    }
    Ok(target)
}

pub async fn is_current_request(conn: &mut PgConnection, request: Uuid) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar("SELECT NOT EXISTS(SELECT 1 FROM notification_requests newer JOIN notification_requests current ON current.id=$1
        WHERE newer.kind=current.kind AND newer.invoice_id IS NOT DISTINCT FROM current.invoice_id
        AND newer.repair_id IS NOT DISTINCT FROM current.repair_id AND newer.gift_card_id IS NOT DISTINCT FROM current.gift_card_id
        AND (newer.requested_at,newer.id)>(current.requested_at,current.id))")
        .bind(request).fetch_one(conn).await?)
}

#[derive(sqlx::FromRow)]
pub struct Attachment {
    pub filename: String,
    pub mime_type: String,
    pub sha256: String,
    pub content: Vec<u8>,
}

pub async fn attachment(db: &PgPool, id: Uuid) -> Result<Attachment, AppError> {
    Ok(sqlx::query_as(
        "SELECT filename,mime_type,sha256,content FROM document_artifacts WHERE id=$1",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

pub async fn insert_recipient(
    conn: &mut PgConnection,
    id: Uuid,
    recipient: &Destination,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO notification_recipients(notification_id,normalized_mobile,customers)
        VALUES($1,$2,$3)
        "#,
    )
    .bind(id)
    .bind(&recipient.mobile)
    .bind(sqlx::types::Json(&recipient.customers))
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn mobiles(
    conn: &mut PgConnection,
    id: Uuid,
    selected_only: bool,
) -> Result<Vec<String>, AppError> {
    Ok(sqlx::query_scalar(
        r#"
        SELECT normalized_mobile
          FROM notification_recipients
         WHERE notification_id = $1
           AND (NOT $2 OR selected)
        "#,
    )
    .bind(id)
    .bind(selected_only)
    .fetch_all(conn)
    .await?)
}

pub async fn select_recipients(
    conn: &mut PgConnection,
    id: Uuid,
    selected: &[String],
    queue: bool,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE notification_recipients
           SET selected = normalized_mobile = ANY($2),
               status = CASE WHEN $3 AND normalized_mobile = ANY($2) THEN 'queued'
                    ELSE 'draft'
                     END
         WHERE notification_id = $1
        "#,
    )
    .bind(id)
    .bind(selected)
    .bind(queue)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn approve(conn: &mut PgConnection, id: Uuid, actor: &str) -> Result<(), AppError> {
    sqlx::query(
        // The write time, not the transaction start: dismissals are ordered
        // against it, and one can commit while this transaction is open.
        "UPDATE notifications SET state='approved',approved_by=$2,approved_at=clock_timestamp() WHERE id=$1",
    )
    .bind(id)
    .bind(actor)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn refresh_version(conn: &mut PgConnection, id: Uuid) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE notifications
           SET preview_version = $2
         WHERE id = $1
        "#,
    )
    .bind(id)
    .bind(Uuid::new_v4())
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn has_started(conn: &mut PgConnection, id: Uuid) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        r#"
        SELECT EXISTS(
                SELECT 1
                  FROM notification_recipients
                 WHERE notification_id = $1
                   AND status IN ('submitting','accepted','delivered','read','uncertain')
               )
        "#,
    )
    .bind(id)
    .fetch_one(conn)
    .await?)
}

pub async fn cancel_unstarted(conn: &mut PgConnection, id: Uuid) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE notification_recipients
           SET status = 'cancelled',
               updated_at = now()
         WHERE notification_id = $1
           AND status IN ('draft','queued')
        "#,
    )
    .bind(id)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn cancel(conn: &mut PgConnection, id: Uuid) -> Result<(), AppError> {
    cancel_unstarted(conn, id).await?;
    sqlx::query(
        r#"
        UPDATE notifications
           SET state = 'cancelled'
         WHERE id = $1
        "#,
    )
    .bind(id)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn preview_invoice(db: &PgPool, id: Uuid) -> Result<Option<Uuid>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT invoice_id FROM notifications WHERE id=$1 AND approved_at IS NULL",
    )
    .bind(id)
    .fetch_optional(db)
    .await?)
}

pub async fn delete_preview(conn: &mut PgConnection, id: Uuid) -> Result<(), AppError> {
    // Approval is permanent, even if a queued send is later cancelled or stale.
    // The recipient cascade removes only draft selections; attempts retain their FK guard.
    sqlx::query("DELETE FROM notifications WHERE id=$1 AND approved_at IS NULL")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(())
}

#[derive(Debug, sqlx::FromRow)]
pub struct Job {
    pub id: Uuid,
    pub notification_id: Uuid,
    pub normalized_mobile: String,
    pub attempt_count: i32,
}

pub async fn recover_leases(db: &PgPool) -> Result<(), AppError> {
    sqlx::query(
        r#"
        WITH expired AS (UPDATE notification_recipients
           SET status = 'uncertain',
               error_message = 'The sender stopped before the result was recorded. Check delivery before explicitly resending.',
               updated_at = now()
         WHERE status = 'submitting'
           AND claimed_at < now() - interval '3 minutes'
        RETURNING id, attempt_count, error_message)
        UPDATE notification_attempts a
           SET outcome = 'uncertain', finished_at = now(), error_message = expired.error_message
          FROM expired
         WHERE a.recipient_id = expired.id AND a.attempt_number = expired.attempt_count
           AND a.finished_at IS NULL
        "#
    )
        .execute(db).await?;
    Ok(())
}

pub async fn next_job(db: &PgPool) -> Result<Option<(Uuid, Uuid)>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT r.id,
               n.notification_request_id
          FROM notification_recipients r
          JOIN notifications n
            ON n.id = r.notification_id
         WHERE r.status = 'queued'
           AND n.state = 'approved'
           AND r.next_attempt_at <= now()
         ORDER BY r.next_attempt_at,
                  r.id
         LIMIT 1
        "#,
    )
    .fetch_optional(db)
    .await?)
}

pub async fn lock_job(conn: &mut PgConnection, id: Uuid) -> Result<Option<Job>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT r.id,
               r.notification_id,
               r.normalized_mobile,
               r.attempt_count
          FROM notification_recipients r
          JOIN notifications n
            ON n.id = r.notification_id
         WHERE r.id = $1
           AND r.status = 'queued'
           AND n.state = 'approved'
           AND r.next_attempt_at <= now()
           FOR UPDATE OF n,
               r SKIP LOCKED
        "#,
    )
    .bind(id)
    .fetch_optional(conn)
    .await?)
}

pub async fn start_attempt(conn: &mut PgConnection, job: &Job) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE notification_recipients
           SET status = 'submitting',
               claimed_at = now(),
               attempt_count = $2,
               updated_at = now()
         WHERE id = $1
        "#,
    )
    .bind(job.id)
    .bind(job.attempt_count)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        r#"
        INSERT INTO notification_attempts(recipient_id,attempt_number,outcome)
        VALUES($1,$2,'preparing')
        "#,
    )
    .bind(job.id)
    .bind(job.attempt_count)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn finish_attempt(
    conn: &mut PgConnection,
    job: &Job,
    next: &str,
    outcome: &str,
    message_id: Option<&str>,
    error: Option<&str>,
    delay: i64,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE notification_recipients
           SET status = $2,
               provider_message_id = COALESCE($3,provider_message_id),
               error_message = $4,
               next_attempt_at = now() + make_interval(secs => $5::float8),
               sent_at = CASE WHEN $2 = 'accepted' THEN now()
                    ELSE sent_at
                     END,
               updated_at = now()
         WHERE id = $1
           AND status = 'submitting'
        "#,
    )
    .bind(job.id)
    .bind(next)
    .bind(message_id)
    .bind(error)
    .bind(delay as f64)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        r#"
        UPDATE notification_attempts
           SET finished_at = now(),
               outcome = $3,
               provider_message_id = $4,
               error_message = $5
         WHERE recipient_id = $1
           AND attempt_number = $2
        "#,
    )
    .bind(job.id)
    .bind(job.attempt_count)
    .bind(outcome)
    .bind(message_id)
    .bind(error)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn request_started(db: &PgPool, job: &Job) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE notification_attempts
           SET outcome = 'request_started'
         WHERE recipient_id = $1
           AND attempt_number = $2
        "#,
    )
    .bind(job.id)
    .bind(job.attempt_count)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn store_webhook(
    db: &PgPool,
    hash: &str,
    payload: serde_json::Value,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO whatsapp_webhook_events(event_hash,payload)
        VALUES($1,$2)
            ON
        CONFLICT DO NOTHING
        "#,
    )
    .bind(hash)
    .bind(sqlx::types::Json(payload))
    .execute(db)
    .await?;
    Ok(())
}

pub async fn pending_webhooks(
    db: &PgPool,
) -> Result<Vec<(i64, sqlx::types::Json<serde_json::Value>, bool)>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT id,
               payload,
               last_checked_at IS NULL AS first_check
          FROM whatsapp_webhook_events
         WHERE NOT processed
         ORDER BY last_checked_at NULLS FIRST,
                  id
         LIMIT 50
        "#,
    )
    .fetch_all(db)
    .await?)
}

pub async fn lock_provider_recipient(
    conn: &mut PgConnection,
    message: &str,
) -> Result<Option<(Uuid, String)>, AppError> {
    Ok(sqlx::query_as(
        "SELECT id,status FROM notification_recipients WHERE provider_message_id=$1 FOR UPDATE",
    )
    .bind(message)
    .fetch_optional(conn)
    .await?)
}

pub async fn delivery_status(
    conn: &mut PgConnection,
    id: Uuid,
    status: &str,
    error: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE notification_recipients
           SET status = $2,
               error_message = $3,
               updated_at = now()
         WHERE id = $1
        "#,
    )
    .bind(id)
    .bind(status)
    .bind(error)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn webhook_checked(db: &PgPool, id: i64, matched: bool) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE whatsapp_webhook_events SET processed=$2,last_checked_at=now() WHERE id=$1",
    )
    .bind(id)
    .bind(matched)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn cleanup(db: &PgPool, config: &super::Config) -> Result<(), AppError> {
    let mut tx = db.begin().await?;
    sqlx::query(
        r#"
        DELETE FROM notifications
         WHERE approved_at IS NULL
           AND (state IN ('stale', 'cancelled')
                OR created_at < now() - make_interval(days => $1))
        "#,
    )
    .bind(config.draft_retention_days)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"
        DELETE
          FROM document_artifacts a
         WHERE created_at < now() - make_interval(days => $1)
           AND NOT EXISTS(
                SELECT 1
                  FROM notifications n
                 WHERE n.artifact_id = a.id
               )
        "#,
    )
    .bind(config.artifact_retention_days)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM whatsapp_webhook_events WHERE created_at < now()-make_interval(days=>$1)",
    )
    .bind(config.webhook_retention_days)
    .execute(&mut *tx)
    .await?;
    super::auto_reply_repository::cleanup(&mut tx, config.webhook_retention_days).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn sends(db: &PgPool, id: Uuid) -> Result<Vec<History>, AppError> {
    Ok(sqlx::query_as(
        r#"
        SELECT n.id, (n.snapshot->>'repairId')::uuid AS repair_id,
               n.kind, n.state, n.approved_at AS created_at,
               1::BIGINT AS send_count,
               count(r.id) FILTER (WHERE r.selected) AS recipient_count,
               count(r.id) FILTER (WHERE r.status IN ('queued','submitting')) AS queued_count,
               count(r.id) FILTER (WHERE r.status = 'accepted') AS accepted_count,
               count(r.id) FILTER (WHERE r.status IN ('delivered','read')) AS delivered_count,
               count(r.id) FILTER (WHERE r.status = 'failed') AS failed_count,
               count(r.id) FILTER (WHERE r.status = 'uncertain') AS uncertain_count,
               count(r.id) FILTER (WHERE r.selected AND r.status = 'cancelled') AS cancelled_count
          FROM notifications n
          LEFT JOIN notification_recipients r ON r.notification_id = n.id
         WHERE (n.invoice_id, n.source_hash) = (
                   SELECT invoice_id, source_hash FROM notifications WHERE id = $1
               )
           AND (CASE n.kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END)
               = (SELECT CASE kind WHEN 'invoice_ready' THEN 'ready' WHEN 'invoice_collected' THEN 'collected' ELSE 'document' END FROM notifications WHERE id = $1)
           AND n.snapshot->>'repairId' IS NOT DISTINCT FROM (SELECT snapshot->>'repairId' FROM notifications WHERE id = $1)
           AND n.notification_request_id = (SELECT notification_request_id FROM notifications WHERE id=$1)
           AND n.approved_at IS NOT NULL
         GROUP BY n.id
         ORDER BY n.approved_at DESC, n.id DESC
        "#,
    ).bind(id).fetch_all(db).await?)
}

/// Hide an outstanding request from the attention queue without sending it.
pub async fn dismiss_request(db: &PgPool, request: Uuid, by: &str) -> Result<(), AppError> {
    // Dismissing doesn't cancel delivery, so it must not hide messages the
    // worker is still going to send.
    let queued: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM notifications n \
         JOIN notification_recipients r ON r.notification_id = n.id \
         WHERE n.notification_request_id = $1 AND r.selected \
           AND r.status IN ('queued', 'submitting'))",
    )
    .bind(request)
    .fetch_one(db)
    .await?;
    if queued {
        return Err(AppError::Conflict(
            "Messages for this notification are still queued for delivery.".into(),
        ));
    }
    let result = sqlx::query(
        "INSERT INTO notification_dismissals(request_id, dismissed_by) \
         SELECT id, $2 FROM notification_requests WHERE id = $1 \
         ON CONFLICT (request_id) DO UPDATE \
         SET dismissed_by = EXCLUDED.dismissed_by, dismissed_at = clock_timestamp()",
    )
    .bind(request)
    .bind(by)
    .execute(db)
    .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound("Notification request not found.".into()));
    }
    Ok(())
}

/// Undo a dismissal so the request needs attention again.
pub async fn restore_request(db: &PgPool, request: Uuid) -> Result<(), AppError> {
    sqlx::query("DELETE FROM notification_dismissals WHERE request_id = $1")
        .bind(request)
        .execute(db)
        .await?;
    Ok(())
}
