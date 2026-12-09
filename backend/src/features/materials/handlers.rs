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
    types::{
        AddStockInput, CreateMaterialInput, Material, MaterialGroup, TransferStockInput,
        UpdateMaterialInput,
    },
};

pub async fn list_materials(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<Material>>, AppError> {
    Ok(Json(service::list_materials(&state, &params).await?))
}

pub async fn list_groups(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<MaterialGroup>>, AppError> {
    Ok(Json(service::list_groups(&state, &params).await?))
}

pub async fn get_material(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(material_id): Path<Uuid>,
) -> Result<Json<Material>, AppError> {
    Ok(Json(service::get_material(&state, material_id).await?))
}

pub async fn create_material(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<CreateMaterialInput>,
) -> Result<Json<Material>, AppError> {
    Ok(Json(
        service::create_material(&state, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn update_material(
    State(state): State<AppState>,
    Path(material_id): Path<Uuid>,
    Json(input): Json<UpdateMaterialInput>,
) -> Result<Json<Material>, AppError> {
    Ok(Json(
        service::update_material(&state, material_id, input).await?,
    ))
}

pub async fn transfer_stock(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(material_id): Path<Uuid>,
    Json(input): Json<TransferStockInput>,
) -> Result<Json<Material>, AppError> {
    Ok(Json(
        service::transfer_stock(&state, material_id, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn add_stock(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(material_id): Path<Uuid>,
    Json(input): Json<AddStockInput>,
) -> Result<Json<Material>, AppError> {
    Ok(Json(
        service::add_stock(&state, material_id, input, &Actor::from_user(&user)).await?,
    ))
}

/// Takes stock off a material — wastage, samples, or a correction. Refused
/// when a location doesn't hold enough, so stock can never go negative.
pub async fn remove_stock(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(material_id): Path<Uuid>,
    Json(input): Json<AddStockInput>,
) -> Result<Json<Material>, AppError> {
    Ok(Json(
        service::remove_stock(&state, material_id, input, &Actor::from_user(&user)).await?,
    ))
}
