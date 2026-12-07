use sqlx::{PgConnection, PgPool};

use super::auto_reply::{Incoming, Job, Settings, Update};
use crate::error::AppError;

pub async fn settings(db: &PgPool) -> Result<Settings, AppError> {
    Ok(sqlx::query_as(
        "SELECT enabled, message, cooldown_hours, max_per_minute, button FROM whatsapp_auto_reply_settings",
    )
    .fetch_one(db)
    .await?)
}

// The singleton lock serializes settings changes, enqueueing, and claims across
// all workers. No in-memory cooldowns or process-local rate limits are used.
async fn lock_settings(conn: &mut PgConnection) -> Result<Settings, AppError> {
    Ok(sqlx::query_as("SELECT enabled, message, cooldown_hours, max_per_minute, button FROM whatsapp_auto_reply_settings FOR UPDATE")
        .fetch_one(conn).await?)
}

pub async fn update(
    db: &PgPool,
    input: &Update,
    actor: &str,
    can_send: bool,
) -> Result<Settings, AppError> {
    let mut tx = db.begin().await?;
    let current = lock_settings(&mut tx).await?;
    // Only switching replies on needs working delivery; while they are already
    // on, staff can still edit the text (the worker sends nothing until
    // delivery is back). Checked on the locked row, so a concurrent disable
    // cannot slip in between the check and the write.
    if input.enabled && !current.enabled && !can_send {
        return Err(AppError::Unavailable(
            "Configure and enable WhatsApp delivery before enabling automatic replies.".into(),
        ));
    }
    let settings = sqlx::query_as::<_, Settings>("UPDATE whatsapp_auto_reply_settings SET enabled=$1, message=$2, cooldown_hours=$3, max_per_minute=$4, updated_by=$5, button=$6 RETURNING enabled, message, cooldown_hours, max_per_minute, button")
        .bind(input.enabled).bind(&input.message).bind(input.cooldown_hours)
        .bind(input.max_per_minute).bind(actor).bind(input.button.as_ref().map(sqlx::types::Json)).fetch_one(&mut *tx).await?;
    if !input.enabled {
        sqlx::query("UPDATE whatsapp_auto_replies SET status='cancelled' WHERE status='queued' OR (status='submitting' AND dispatch_started_at IS NULL)")
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(settings)
}

pub async fn disable(db: &PgPool, actor: &str) -> Result<Settings, AppError> {
    let mut tx = db.begin().await?;
    lock_settings(&mut tx).await?;
    let settings = sqlx::query_as::<_, Settings>(
        "UPDATE whatsapp_auto_reply_settings SET enabled=FALSE, updated_by=$1 RETURNING enabled, message, cooldown_hours, max_per_minute, button",
    )
    .bind(actor)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE whatsapp_auto_replies SET status='cancelled' WHERE status='queued' OR (status='submitting' AND dispatch_started_at IS NULL)")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(settings)
}

/// Whether either of the customer's identifiers is still cooling down.
async fn cooling_down(
    conn: &mut PgConnection,
    phone: &str,
    customer: &str,
    alias: Option<&str>,
    hours: i32,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM whatsapp_auto_reply_contacts WHERE phone_number_id=$1 AND customer_key IN ($2, $3) AND last_attempt_at > clock_timestamp()-make_interval(hours=>$4))")
        .bind(phone).bind(customer).bind(alias).bind(hours).fetch_one(conn).await?)
}

/// Records an inbound message, queueing a reply only when `may_queue` and the
/// current settings allow one.
pub async fn enqueue(db: &PgPool, incoming: &Incoming, may_queue: bool) -> Result<(), AppError> {
    let mut tx = db.begin().await?;
    let settings = lock_settings(&mut tx).await?;
    // Remember suppressed messages too: enabling later must never replay them.
    let inserted = sqlx::query("INSERT INTO whatsapp_auto_replies(inbound_message_id,phone_number_id,customer_key,alias_key,destination,destination_field,received_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING")
        .bind(&incoming.id).bind(&incoming.phone_number_id).bind(&incoming.customer_key)
        .bind(&incoming.alias_key).bind(&incoming.destination).bind(incoming.destination_field).bind(incoming.received_at)
        .execute(&mut *tx).await?.rows_affected() == 1;
    if inserted && settings.enabled && may_queue {
        let pending: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM whatsapp_auto_replies WHERE phone_number_id=$1 AND status IN ('queued','submitting') AND (customer_key IN ($2, $3) OR alias_key IN ($2, $3)))")
            .bind(&incoming.phone_number_id).bind(&incoming.customer_key).bind(&incoming.alias_key)
            .fetch_one(&mut *tx).await?;
        if !pending
            && !cooling_down(
                &mut tx,
                &incoming.phone_number_id,
                &incoming.customer_key,
                incoming.alias_key.as_deref(),
                settings.cooldown_hours,
            )
            .await?
        {
            sqlx::query(
                "UPDATE whatsapp_auto_replies SET status='queued' WHERE inbound_message_id=$1",
            )
            .bind(&incoming.id)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

pub async fn claim(
    db: &PgPool,
    phone: Option<&str>,
    can_send: bool,
) -> Result<Option<Job>, AppError> {
    let mut tx = db.begin().await?;
    let settings = lock_settings(&mut tx).await?;
    // An interrupted submission that had started may already have reached
    // Meta: mark it uncertain and never replay it. One that never started
    // (no dispatch_started_at) sent nothing and recorded no cooldown, so it is
    // cancelled instead. Neither keeps a place in the rate window: only
    // started dispatches count there.
    sqlx::query("UPDATE whatsapp_auto_replies SET status=CASE WHEN dispatch_started_at IS NULL THEN 'cancelled' ELSE 'uncertain' END, error_message=CASE WHEN dispatch_started_at IS NULL THEN 'Worker stopped before submitting; nothing was sent.' ELSE 'Worker stopped during submission; automatic retry disabled.' END WHERE status='submitting' AND attempted_at < clock_timestamp()-interval '3 minutes'")
        .execute(&mut *tx).await?;
    // Leave an hour of margin inside Meta's 24-hour customer-service window.
    // Disabled delivery is handled by the shared settings update, not per-worker
    // process state; only global expiry is terminal here.
    sqlx::query("UPDATE whatsapp_auto_replies SET status='cancelled' WHERE status='queued' AND received_at < clock_timestamp()-interval '23 hours'")
        .execute(&mut *tx).await?;
    let (true, true, Some(phone_number)) = (settings.enabled, can_send, phone) else {
        tx.commit().await?;
        return Ok(None);
    };
    let recent: i64 = sqlx::query_scalar("SELECT count(*) FROM whatsapp_auto_replies WHERE (status='submitting' AND dispatch_started_at IS NULL) OR dispatch_started_at > statement_timestamp()-interval '1 minute'")
        .fetch_one(&mut *tx).await?;
    if recent >= i64::from(settings.max_per_minute) {
        tx.commit().await?;
        return Ok(None);
    }
    // A candidate still in cooldown (say, after the cooldown was raised) is
    // suppressed and the next one is tried, so it cannot stall the queue.
    let (id, destination, destination_field) = loop {
        let candidate: Option<(String, String, String, Option<String>, String, String)> = sqlx::query_as("SELECT inbound_message_id,phone_number_id,customer_key,alias_key,destination,destination_field FROM whatsapp_auto_replies WHERE status='queued' AND phone_number_id=$1 ORDER BY created_at,inbound_message_id LIMIT 1 FOR UPDATE")
            .bind(phone_number)
            .fetch_optional(&mut *tx).await?;
        let Some((id, phone, customer, alias, destination, destination_field)) = candidate else {
            tx.commit().await?;
            return Ok(None);
        };
        if !cooling_down(
            &mut tx,
            &phone,
            &customer,
            alias.as_deref(),
            settings.cooldown_hours,
        )
        .await?
        {
            break (id, destination, destination_field);
        }
        sqlx::query(
            "UPDATE whatsapp_auto_replies SET status='suppressed' WHERE inbound_message_id=$1",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
    };
    sqlx::query("UPDATE whatsapp_auto_replies SET status='submitting', attempted_at=clock_timestamp(), dispatch_started_at=NULL WHERE inbound_message_id=$1 AND status='queued'")
        .bind(&id).execute(&mut *tx).await?;
    // Committing the claim is the on/off cutoff. The approved settings are
    // frozen for this one in-flight request; disabling cancels every queued one.
    tx.commit().await?;
    Ok(Some(Job {
        id,
        destination,
        destination_field,
        message: settings.message,
        button: settings.button.map(|button| button.0),
    }))
}

// The cooldown starts with the submission itself, not the earlier claim, so a
// delay between the two cannot shorten it. Both writes are one statement: a
// started submission always carries its cooldown. A reservation that never
// starts sends nothing and records none; its submitting row still blocks
// another reply to the same customer until it resolves.
pub async fn mark_dispatch_started(db: &PgPool, id: &str) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar("WITH started AS (UPDATE whatsapp_auto_replies SET dispatch_started_at=clock_timestamp() WHERE inbound_message_id=$1 AND status='submitting' AND dispatch_started_at IS NULL RETURNING phone_number_id, customer_key, alias_key, dispatch_started_at), contacts AS (INSERT INTO whatsapp_auto_reply_contacts(phone_number_id,customer_key,last_attempt_at) SELECT phone_number_id, key, dispatch_started_at FROM started CROSS JOIN LATERAL unnest(ARRAY[customer_key, alias_key]) AS key WHERE key IS NOT NULL ON CONFLICT(phone_number_id,customer_key) DO UPDATE SET last_attempt_at=EXCLUDED.last_attempt_at) SELECT count(*) FROM started")
        .bind(id).fetch_one(db).await.map(|n: i64| n == 1)?)
}

/// Undoes the cooldown a submission recorded, for a request that provably
/// never left this server. Only rows still carrying this submission's start
/// time are removed, so a later reply's cooldown is never touched.
pub async fn release_cooldown(db: &PgPool, id: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM whatsapp_auto_reply_contacts c USING whatsapp_auto_replies r WHERE r.inbound_message_id=$1 AND c.phone_number_id=r.phone_number_id AND c.customer_key IN (r.customer_key, r.alias_key) AND c.last_attempt_at=r.dispatch_started_at")
        .bind(id).execute(db).await?;
    Ok(())
}

pub async fn finish(
    db: &PgPool,
    id: &str,
    status: &str,
    message_id: Option<&str>,
    error: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query("UPDATE whatsapp_auto_replies SET status=$2, provider_message_id=COALESCE($3, provider_message_id), error_message=$4 WHERE inbound_message_id=$1 AND status IN ('submitting','uncertain')")
        .bind(id).bind(status).bind(message_id).bind(error).execute(db).await?;
    Ok(())
}

/// Applies a Meta delivery status to the automatic reply it belongs to, if
/// any. Returns whether the provider message ID was an automatic reply.
pub async fn delivery_status(
    conn: &mut PgConnection,
    provider_id: &str,
    incoming: &str,
    error: Option<&str>,
) -> Result<bool, AppError> {
    let current: Option<String> = sqlx::query_scalar(
        "SELECT status FROM whatsapp_auto_replies WHERE provider_message_id=$1 FOR UPDATE",
    )
    .bind(provider_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(current) = current else {
        return Ok(false);
    };
    if let Some(next) = super::worker::next_status(&current, incoming) {
        sqlx::query("UPDATE whatsapp_auto_replies SET status=$2, error_message=CASE WHEN $2='failed' THEN $3 ELSE error_message END WHERE provider_message_id=$1")
            .bind(provider_id)
            .bind(next)
            .bind(error)
            .execute(conn)
            .await?;
    }
    Ok(true)
}

pub async fn cleanup(conn: &mut PgConnection, retention_days: i32) -> Result<(), AppError> {
    sqlx::query("DELETE FROM whatsapp_auto_replies WHERE created_at < clock_timestamp()-make_interval(days=>$1) AND status NOT IN ('queued','submitting')")
        .bind(retention_days.max(8)).execute(&mut *conn).await?;
    sqlx::query("DELETE FROM whatsapp_auto_reply_contacts WHERE last_attempt_at < clock_timestamp()-interval '8 days'")
        .execute(conn).await?;
    Ok(())
}
