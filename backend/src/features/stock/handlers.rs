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
};

use super::{
    service,
    types::{MovementScope, SetReorderLevelsInput, StockMovement},
};

pub async fn list_movements(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Query(scope): Query<MovementScope>,
    params: ListParams,
) -> Result<Json<Page<StockMovement>>, AppError> {
    Ok(Json(
        service::list_movements(&state, params, scope.item.as_deref()).await?,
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
