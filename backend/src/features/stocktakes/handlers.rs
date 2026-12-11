use axum::{
    extract::{Path, State},
    http::StatusCode,
    Extension, Json,
};
use uuid::Uuid;

use crate::{
    auth::AuthenticatedUser,
    error::AppError,
    list::{ListParams, Page},
    state::AppState,
    stock_ledger::Actor,
};

use super::{
    service,
    types::{
        CloseStocktakeInput, ItemKind, SaveCountInput, SheetRow, StartStocktakeInput, Stocktake,
        StocktakePreview,
    },
};

pub async fn list_stocktakes(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<Stocktake>>, AppError> {
    Ok(Json(service::list_stocktakes(&state, &params).await?))
}

pub async fn get_stocktake(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
) -> Result<Json<Stocktake>, AppError> {
    Ok(Json(service::get_stocktake(&state, id).await?))
}

pub async fn start_stocktake(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<StartStocktakeInput>,
) -> Result<Json<Stocktake>, AppError> {
    Ok(Json(
        service::start_stocktake(&state, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn list_sheet(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    params: ListParams,
) -> Result<Json<Page<SheetRow>>, AppError> {
    Ok(Json(service::list_sheet(&state, id, params).await?))
}

pub async fn save_count(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<SaveCountInput>,
) -> Result<Json<SheetRow>, AppError> {
    Ok(Json(
        service::save_count(&state, id, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn clear_count(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path((id, kind, item_id)): Path<(Uuid, ItemKind, Uuid)>,
) -> Result<StatusCode, AppError> {
    service::clear_count(&state, id, kind, item_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn preview_stocktake(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
) -> Result<Json<StocktakePreview>, AppError> {
    Ok(Json(service::preview_stocktake(&state, id).await?))
}

pub async fn confirm_stocktake(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<CloseStocktakeInput>,
) -> Result<Json<Stocktake>, AppError> {
    Ok(Json(
        service::confirm_stocktake(&state, id, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn abandon_stocktake(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(id): Path<Uuid>,
    Json(input): Json<CloseStocktakeInput>,
) -> Result<Json<Stocktake>, AppError> {
    Ok(Json(
        service::abandon_stocktake(&state, id, input, &Actor::from_user(&user)).await?,
    ))
}
