use axum::{
    extract::{Path, State},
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
    types::{CreateProductFamilyInput, ProductFamily, UpdateProductFamilyInput},
};

pub async fn list_families(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<ProductFamily>>, AppError> {
    Ok(Json(service::list_families(&state, &params).await?))
}

pub async fn create_family(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<CreateProductFamilyInput>,
) -> Result<Json<ProductFamily>, AppError> {
    Ok(Json(
        service::create_family(&state, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn update_family(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(family_id): Path<Uuid>,
    Json(input): Json<UpdateProductFamilyInput>,
) -> Result<Json<ProductFamily>, AppError> {
    Ok(Json(
        service::update_family(&state, family_id, input).await?,
    ))
}
