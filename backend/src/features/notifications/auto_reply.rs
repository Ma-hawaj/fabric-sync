use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{auto_reply_repository as repository, service, worker};
use crate::{error::AppError, state::AppState};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LinkButton {
    pub label: String,
    pub url: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub message: String,
    pub cooldown_hours: i32,
    pub max_per_minute: i32,
    pub button: Option<sqlx::types::Json<LinkButton>>,
    #[sqlx(skip)]
    pub delivery_configured: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Update {
    pub enabled: bool,
    pub message: String,
    pub cooldown_hours: i32,
    pub max_per_minute: i32,
    #[serde(default)]
    pub button: Option<LinkButton>,
}

pub async fn settings(state: &AppState) -> Result<Settings, AppError> {
    let mut settings = repository::settings(state.db()).await?;
    settings.delivery_configured = state.notifications().can_send();
    Ok(settings)
}

pub async fn update(
    state: &AppState,
    mut input: Update,
    actor: &str,
) -> Result<Settings, AppError> {
    input.message = input.message.trim().into();
    if input.message.chars().count() > 4096 {
        return Err(AppError::BadRequest(
            "Keep the reply message within 4,096 characters.".into(),
        ));
    }
    if input.enabled && input.message.is_empty() {
        return Err(AppError::BadRequest(
            "Enter a reply message before enabling automatic replies.".into(),
        ));
    }
    if !(1..=168).contains(&input.cooldown_hours) || !(1..=60).contains(&input.max_per_minute) {
        return Err(AppError::BadRequest("Choose a cooldown from 1 to 168 hours and a rate limit from 1 to 60 replies per minute.".into()));
    }
    if let Some(button) = &mut input.button {
        button.label = button.label.trim().into();
        button.url = button.url.trim().into();
        if button.label.is_empty()
            || button.label.chars().count() > 20
            || button.label.chars().any(char::is_control)
        {
            return Err(AppError::BadRequest(
                "Enter a button label of up to 20 characters.".into(),
            ));
        }
        let url = reqwest::Url::parse(&button.url).map_err(|_| {
            AppError::BadRequest("Enter a complete http:// or https:// button URL.".into())
        })?;
        if !matches!(url.scheme(), "http" | "https")
            || !(button.url.to_ascii_lowercase().starts_with("http://")
                || button.url.to_ascii_lowercase().starts_with("https://"))
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || button.url.chars().count() > 2048
            || button
                .url
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(AppError::BadRequest("Enter a complete http:// or https:// button URL without credentials or spaces, up to 2,048 characters.".into()));
        }
        if input.message.chars().count() > 1024 {
            return Err(AppError::BadRequest(
                "Keep the reply within 1,024 characters when adding a button.".into(),
            ));
        }
    }
    let mut settings =
        repository::update(state.db(), &input, actor, state.notifications().can_send()).await?;
    settings.delivery_configured = state.notifications().can_send();
    Ok(settings)
}

pub async fn disable(state: &AppState, actor: &str) -> Result<Settings, AppError> {
    let mut settings = repository::disable(state.db(), actor).await?;
    settings.delivery_configured = state.notifications().can_send();
    Ok(settings)
}

pub(super) struct Incoming {
    pub id: String,
    pub phone_number_id: String,
    pub customer_key: String,
    pub alias_key: Option<String>,
    pub destination: String,
    pub destination_field: &'static str,
    pub received_at: DateTime<Utc>,
}

pub(super) struct Job {
    pub id: String,
    pub destination: String,
    pub destination_field: String,
    pub message: String,
    pub button: Option<LinkButton>,
}

fn incoming(phone: &str, value: &Value, message: &Value, now: DateTime<Utc>) -> Option<Incoming> {
    if value["metadata"]["phone_number_id"].as_str()? != phone || message.get("group_id").is_some()
    {
        return None;
    }
    // Reactions, system events, unsupported messages, and message echoes must
    // never generate replies. Status-only events have no messages array.
    if !matches!(
        message["type"].as_str()?,
        "text"
            | "image"
            | "audio"
            | "video"
            | "document"
            | "sticker"
            | "location"
            | "contacts"
            | "interactive"
            | "button"
            | "order"
    ) {
        return None;
    }
    let id = message["id"].as_str()?.trim();
    // Reject IDs the database could never store (NUL and other control
    // characters): a message that fails to insert fails the whole webhook so
    // Meta retries it, and one that can never insert would block it for good.
    if id.is_empty() || id.len() > 512 || id.chars().any(char::is_control) {
        return None;
    }
    let timestamp = message["timestamp"].as_str()?.parse::<i64>().ok()?;
    let received_at = DateTime::from_timestamp(timestamp, 0)?;
    if received_at < now - Duration::hours(23) || received_at > now + Duration::minutes(5) {
        return None;
    }
    let from = message["from"]
        .as_str()
        .filter(|s| (8..=15).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()));
    let user_id = message["from_user_id"].as_str().filter(|s| {
        !s.is_empty()
            // Meta's BSUID: a two-letter country prefix and a period, then up
            // to 128 alphanumeric characters.
            && s.len() <= 131
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
    });
    if from.is_some_and(|from| {
        value["metadata"]["display_phone_number"]
            .as_str()
            .is_some_and(|own| own.chars().filter(char::is_ascii_digit).eq(from.chars()))
    }) {
        return None;
    }
    let (destination, destination_field) = if let Some(from) = from {
        (from, "to")
    } else {
        (user_id?, "recipient")
    };
    Some(Incoming {
        id: id.into(),
        phone_number_id: phone.into(),
        // The phone number is the stable key whenever Meta sends it; the user
        // id rides along as an alias so either one finds the cooldown.
        customer_key: destination.into(),
        alias_key: user_id.filter(|id| *id != destination).map(Into::into),
        destination: destination.into(),
        destination_field,
        received_at,
    })
}

/// Receipt path: decide eligibility now, under the settings lock.
///
/// Every message is attempted; the first error is returned afterwards, so the
/// webhook is answered with an error and Meta retries it (the insert is
/// idempotent, so messages that did succeed are not queued twice).
pub async fn enqueue(state: &AppState, payload: &Value) -> Result<(), AppError> {
    store(state, payload, state.notifications().can_send()).await
}

/// Crash-recovery fallback for stored webhooks whose receipt-path insert may
/// be missing. It only records the messages (as suppressed) so they can never
/// be replayed: the settings in force when they arrived are unknown, and a
/// reply must never be decided under settings that changed afterwards.
pub async fn record(state: &AppState, payload: &Value) -> Result<(), AppError> {
    store(state, payload, false).await
}

async fn store(state: &AppState, payload: &Value, may_queue: bool) -> Result<(), AppError> {
    let Some(phone) = state.notifications().phone_number_id.as_deref() else {
        return Ok(());
    };
    let mut first_error = None;
    for entry in payload["entry"].as_array().into_iter().flatten() {
        for change in entry["changes"].as_array().into_iter().flatten() {
            if change["field"].as_str() != Some("messages") {
                continue;
            }
            let value = &change["value"];
            for message in value["messages"].as_array().into_iter().flatten() {
                let Some(incoming) = incoming(phone, value, message, Utc::now()) else {
                    continue;
                };
                // One message failing must not keep the others in this
                // webhook from being queued.
                if let Err(error) = repository::enqueue(state.db(), &incoming, may_queue).await {
                    tracing::warn!(error=?error, inbound_message_id=%incoming.id, "WhatsApp inbound message could not be stored");
                    first_error.get_or_insert(error);
                }
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// Replies sent per worker pass. Automatic replies run in their own worker
/// loop (see `worker::start`), so a slow Graph API never holds up approved
/// notifications; the cap still returns control regularly so expiry and lease
/// recovery in `claim` keep running. `claim` enforces the per-minute limit
/// across workers.
const MAX_REPLIES_PER_PASS: usize = 10;

pub async fn tick(state: &AppState) -> Result<(), AppError> {
    // Build the client before anything is claimed: a failure here must not
    // leave a customer in cooldown for a request that was never sent.
    let client = service::http_client()?;
    for _ in 0..MAX_REPLIES_PER_PASS {
        let config = state.notifications();
        let Some(job) = repository::claim(
            state.db(),
            config.phone_number_id.as_deref(),
            config.can_send(),
        )
        .await?
        else {
            return Ok(());
        };
        if !repository::mark_dispatch_started(state.db(), &job.id).await? {
            continue;
        }
        let mut body = if let Some(button) = &job.button {
            json!({"messaging_product":"whatsapp", "type":"interactive", "interactive":{
                "type":"cta_url", "body":{"text":job.message},
                "action":{"name":"cta_url", "parameters":{"display_text":button.label,"url":button.url}}
            }})
        } else {
            json!({"messaging_product":"whatsapp", "type":"text", "text":{"body":job.message,"preview_url":false}})
        };
        body[&job.destination_field] = json!(job.destination);
        let result = client
            .post(format!("{}/messages", worker::graph_root(config)))
            .bearer_auth(config.access_token.as_deref().unwrap_or_default())
            .json(&body)
            .send()
            .await;
        // Whether the request provably did not result in a message, so the
        // cooldown it recorded is handed back.
        let mut release = false;
        let (status, id, error) = match result {
            Ok(response) => match worker::graph_response(response, true).await {
                Ok(value) => match value["messages"][0]["id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                {
                    Some(id) => ("accepted", Some(id.to_owned()), None),
                    None => (
                        "uncertain",
                        None,
                        Some("Meta returned no message ID.".into()),
                    ),
                },
                Err(error) => {
                    // A rate limit or server error is Meta explicitly refusing
                    // the request: nothing was sent, so the customer is not
                    // held to the cooldown. The reply is still not resent
                    // (at most one attempt per message); their next message
                    // can get one.
                    release = error.retry && !error.uncertain;
                    (
                        if error.uncertain {
                            "uncertain"
                        } else {
                            "failed"
                        },
                        None,
                        Some(error.message),
                    )
                }
            },
            // The connection was never made, so Meta cannot have received
            // the request: record a failure and give the customer their
            // cooldown back rather than ignore them for the whole period.
            Err(error) if error.is_connect() || error.is_builder() => {
                release = true;
                (
                    "failed",
                    None,
                    Some(format!(
                        "The automatic reply could not reach WhatsApp: {error}"
                    )),
                )
            }
            Err(_) => (
                "uncertain",
                None,
                Some("The automatic reply result is unknown; automatic retry disabled.".into()),
            ),
        };
        if status != "accepted" {
            tracing::warn!(inbound_message_id=%job.id, outcome=status, "WhatsApp automatic reply was not confirmed");
        }
        // Record the outcome first: if releasing the cooldown then fails, the
        // row is still correctly `failed` (not left to become `uncertain`).
        repository::finish(state.db(), &job.id, status, id.as_deref(), error.as_deref()).await?;
        if release {
            if let Err(error) = repository::release_cooldown(state.db(), &job.id).await {
                tracing::warn!(error=?error, inbound_message_id=%job.id, "WhatsApp automatic reply cooldown could not be released");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
