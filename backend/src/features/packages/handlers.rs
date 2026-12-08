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
};

use super::{
    service,
    types::{CreatePackageInput, Package, UpdatePackageInput},
};

pub async fn list_packages(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<Package>>, AppError> {
    Ok(Json(service::list_packages(&state, &params).await?))
}

pub async fn get_package(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(package_id): Path<Uuid>,
) -> Result<Json<Package>, AppError> {
    Ok(Json(service::get_package(&state, package_id).await?))
}

pub async fn create_package(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Json(input): Json<CreatePackageInput>,
) -> Result<Json<Package>, AppError> {
    Ok(Json(service::create_package(&state, input).await?))
}

pub async fn update_package(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(package_id): Path<Uuid>,
    Json(input): Json<UpdatePackageInput>,
) -> Result<Json<Package>, AppError> {
    Ok(Json(
        service::update_package(&state, package_id, input).await?,
    ))
}
