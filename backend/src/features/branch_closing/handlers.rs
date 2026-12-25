use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Extension, Json,
};
use uuid::Uuid;

use super::{service, types::*};
use crate::{auth::AuthenticatedUser, error::AppError, state::AppState};

/// Every write here is part of a cash audit trail, so it needs a name on it.
fn actor(user: &AuthenticatedUser) -> Result<&str, AppError> {
    user.subject()
        .filter(|subject| !subject.trim().is_empty())
        .ok_or_else(|| {
            AppError::Unauthorized("a user identity is required to record this change".into())
        })
}

pub async fn get_report(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Query(query): Query<ReportQuery>,
) -> Result<Json<Report>, AppError> {
    Ok(Json(
        service::report(&state, query.branch_id, query.date).await?,
    ))
}

pub async fn get_status(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Query(query): Query<StatusQuery>,
) -> Result<Json<DayStatus>, AppError> {
    Ok(Json(service::status(&state, query.branch_id).await?))
}

pub async fn update_settings(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Json(input): Json<UpdateSettingsInput>,
) -> Result<Json<DayStatus>, AppError> {
    Ok(Json(service::update_settings(&state, input).await?))
}

pub async fn save_opening(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<SaveOpeningInput>,
) -> Result<StatusCode, AppError> {
    service::save_opening(&state, input, actor(&user)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn correct_opening(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<CorrectOpeningInput>,
) -> Result<StatusCode, AppError> {
    service::correct_opening(&state, id, input, actor(&user)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn record_expense(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<RecordExpenseInput>,
) -> Result<StatusCode, AppError> {
    service::record_expense(&state, input, actor(&user)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn void_expense(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<ReasonInput>,
) -> Result<StatusCode, AppError> {
    service::void_expense(&state, id, &input.reason, actor(&user)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn close_day(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<CloseDayInput>,
) -> Result<StatusCode, AppError> {
    service::close_day(&state, input, actor(&user)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn reopen_day(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<ReasonInput>,
) -> Result<StatusCode, AppError> {
    service::reopen_day(&state, id, &input.reason, actor(&user)?).await?;
    Ok(StatusCode::NO_CONTENT)
}
