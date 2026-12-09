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
    types::{CreateMaterialFamilyInput, MaterialFamily, UpdateMaterialFamilyInput},
};

pub async fn list_families(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<MaterialFamily>>, AppError> {
    Ok(Json(service::list_families(&state, &params).await?))
}

pub async fn create_family(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<CreateMaterialFamilyInput>,
) -> Result<Json<MaterialFamily>, AppError> {
    let actor = crate::stock_ledger::Actor::from_user(&user);
    Ok(Json(service::create_family(&state, input, &actor).await?))
}

pub async fn update_family(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(family_id): Path<Uuid>,
    Json(input): Json<UpdateMaterialFamilyInput>,
) -> Result<Json<MaterialFamily>, AppError> {
    Ok(Json(
        service::update_family(&state, family_id, input).await?,
    ))
}
