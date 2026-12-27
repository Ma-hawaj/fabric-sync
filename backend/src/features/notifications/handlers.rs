use super::{attention, repository, service, types::*, worker};
use crate::{auth::AuthenticatedUser, error::AppError, state::AppState};
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

pub async fn list(
    State(state): State<AppState>,
    params: crate::list::ListParams,
) -> Result<Json<crate::list::Page<AttentionRow>>, AppError> {
    Ok(Json(attention::list(state.db(), &params).await?))
}

pub async fn attention_summary(
    State(state): State<AppState>,
) -> Result<Json<attention::AttentionSummary>, AppError> {
    Ok(Json(attention::summary(state.db()).await?))
}

pub async fn dismiss(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(request_id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    repository::dismiss_request(state.db(), request_id, user.subject().unwrap_or("staff")).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn restore(
    State(state): State<AppState>,
    Path(request_id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    repository::restore_request(state.db(), request_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn prepare(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
    Json(input): Json<PrepareInput>,
) -> Result<Json<Notification>, AppError> {
    let repair_id = match input.resend_of {
        Some(id) => input
            .repair_id
            .or(repository::get(state.db(), id).await?.snapshot.repair_id),
        None => input.repair_id,
    };
    let notification =
        service::prepare(&state, invoice_id, input, user.subject().unwrap_or("staff")).await?;
    if repair_id.is_some() && notification.snapshot.repair_id != repair_id {
        service::discard_preview(&state, notification.id).await?;
        return Err(AppError::Unavailable(
            "Repair-ready sending is not available on this server.".into(),
        ));
    }
    Ok(Json(notification))
}
pub async fn get(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Notification>, AppError> {
    Ok(Json(service::get(&state, id).await?))
}
pub async fn discard_preview(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    service::discard_preview(&state, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
pub async fn history(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<History>>, AppError> {
    Ok(Json(repository::history(state.db(), id).await?))
}
pub async fn sends(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<History>>, AppError> {
    Ok(Json(repository::sends(state.db(), id).await?))
}
pub async fn send(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<SendInput>,
) -> Result<Json<Notification>, AppError> {
    Ok(Json(
        service::approve(&state, id, input, user.subject().unwrap_or("staff"), true).await?,
    ))
}
pub async fn selection(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<SendInput>,
) -> Result<Json<Notification>, AppError> {
    Ok(Json(
        service::approve(&state, id, input, user.subject().unwrap_or("staff"), false).await?,
    ))
}
pub async fn add_recipient(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(input): Json<AddRecipientInput>,
) -> Result<Json<Notification>, AppError> {
    Ok(Json(service::add_recipient(&state, id, input).await?))
}
pub async fn cancel(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Notification>, AppError> {
    Ok(Json(service::cancel(&state, id).await?))
}
pub async fn resend(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<ResendInput>,
) -> Result<Json<Notification>, AppError> {
    let repair_id = repository::get(state.db(), id).await?.snapshot.repair_id;
    let notification = service::resend(
        &state,
        id,
        input.request_id,
        user.subject().unwrap_or("staff"),
    )
    .await?;
    if notification.snapshot.repair_id != repair_id {
        service::discard_preview(&state, notification.id).await?;
        return Err(AppError::Unavailable(
            "Repair-ready sending is not available on this server.".into(),
        ));
    }
    Ok(Json(notification))
}

pub async fn document(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<DocumentMetadata>, AppError> {
    let artifact_id = service::document(&state, id).await?;
    Ok(Json(
        repository::artifact_metadata(state.db(), artifact_id).await?,
    ))
}
pub async fn metadata(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<DocumentMetadata>, AppError> {
    Ok(Json(repository::artifact_metadata(state.db(), id).await?))
}
pub async fn content(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Response, AppError> {
    let (filename, mime_type, bytes) = repository::artifact_content(state.db(), id).await?;
    Ok((
        [
            (header::CONTENT_TYPE, mime_type),
            (
                header::CONTENT_DISPOSITION,
                format!("inline; filename=\"{filename}\""),
            ),
            (header::CACHE_CONTROL, "private, no-store".into()),
        ],
        bytes,
    )
        .into_response())
}
pub async fn capabilities(State(state): State<AppState>) -> Json<Value> {
    let config = state.notifications();
    Json(
        json!({"canSend":config.can_send(),"canRender":config.renderer_url.is_some(),"language":config.language}),
    )
}
#[derive(Deserialize)]
pub struct Challenge {
    #[serde(rename = "hub.mode")]
    mode: String,
    #[serde(rename = "hub.verify_token")]
    token: String,
    #[serde(rename = "hub.challenge")]
    challenge: String,
}
pub async fn verify(
    State(state): State<AppState>,
    Query(query): Query<Challenge>,
) -> Result<String, AppError> {
    if query.mode != "subscribe"
        || !worker::valid_verification_token(
            state.notifications().verification_token.as_deref(),
            &query.token,
        )
    {
        return Err(AppError::Unauthorized(
            "Invalid webhook verification token.".into(),
        ));
    }
    Ok(query.challenge)
}
pub async fn webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, AppError> {
    let secret =
        state.notifications().app_secret.as_deref().ok_or_else(|| {
            AppError::Unavailable("Webhook verification is not configured.".into())
        })?;
    let signature = headers
        .get("x-hub-signature-256")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    if !worker::valid_signature(secret, &body, signature) {
        return Err(AppError::Unauthorized("Invalid webhook signature.".into()));
    }
    worker::receive_webhook(&state, &body).await?;
    Ok(StatusCode::OK)
}

pub async fn auto_reply_settings(
    State(state): State<AppState>,
) -> Result<Json<super::auto_reply::Settings>, AppError> {
    Ok(Json(super::auto_reply::settings(&state).await?))
}

pub async fn update_auto_reply(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<super::auto_reply::Update>,
) -> Result<Json<super::auto_reply::Settings>, AppError> {
    Ok(Json(
        super::auto_reply::update(&state, input, user.subject().unwrap_or("staff")).await?,
    ))
}

pub async fn disable_auto_reply(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
) -> Result<Json<super::auto_reply::Settings>, AppError> {
    Ok(Json(
        super::auto_reply::disable(&state, user.subject().unwrap_or("staff")).await?,
    ))
}
