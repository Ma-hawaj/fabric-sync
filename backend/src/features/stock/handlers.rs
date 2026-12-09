use axum::{
    extract::{Path, Query, State},
    Extension, Json,
};
use uuid::Uuid;

use crate::{
    auth::AuthenticatedUser,
    error::AppError,
    features::{materials::types::Material, products::types::Product},
    list::{ListParams, Page},
    state::AppState,
    stock_ledger::Actor,
};

use super::{
    service,
    types::{
        ConfirmStocktakeInput, ConfirmedStocktake, SetReorderLevelsInput, SheetQuery,
        StockMovement, StocktakeSheetRow,
    },
};

pub async fn list_movements(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<StockMovement>>, AppError> {
    Ok(Json(service::list_movements(&state, &params).await?))
}

pub async fn stocktake_sheet(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Query(query): Query<SheetQuery>,
) -> Result<Json<Vec<StocktakeSheetRow>>, AppError> {
    Ok(Json(
        service::stocktake_sheet(&state, query.location_id).await?,
    ))
}

pub async fn confirm_stocktake(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<ConfirmStocktakeInput>,
) -> Result<Json<ConfirmedStocktake>, AppError> {
    Ok(Json(
        service::confirm_stocktake(&state, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn set_material_reorder_levels(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(material_id): Path<Uuid>,
    Json(input): Json<SetReorderLevelsInput>,
) -> Result<Json<Material>, AppError> {
    Ok(Json(
        service::set_material_reorder_levels(&state, material_id, input).await?,
    ))
}

pub async fn set_product_reorder_levels(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(product_id): Path<Uuid>,
    Json(input): Json<SetReorderLevelsInput>,
) -> Result<Json<Product>, AppError> {
    Ok(Json(
        service::set_product_reorder_levels(&state, product_id, input).await?,
    ))
}
