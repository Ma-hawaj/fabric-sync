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
        AddStockInput, CreateProductInput, Product, ProductGroup, TransferStockInput,
        UpdateProductInput,
    },
};

pub async fn list_products(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<Product>>, AppError> {
    Ok(Json(service::list_products(&state, &params).await?))
}

pub async fn list_groups(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<ProductGroup>>, AppError> {
    Ok(Json(service::list_groups(&state, &params).await?))
}

pub async fn get_product(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(product_id): Path<Uuid>,
) -> Result<Json<Product>, AppError> {
    Ok(Json(service::get_product(&state, product_id).await?))
}

pub async fn create_product(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<CreateProductInput>,
) -> Result<Json<Product>, AppError> {
    Ok(Json(
        service::create_product(&state, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn update_product(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(product_id): Path<Uuid>,
    Json(input): Json<UpdateProductInput>,
) -> Result<Json<Product>, AppError> {
    Ok(Json(
        service::update_product(&state, product_id, input).await?,
    ))
}

pub async fn add_stock(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(product_id): Path<Uuid>,
    Json(input): Json<AddStockInput>,
) -> Result<Json<Product>, AppError> {
    Ok(Json(
        service::add_stock(&state, product_id, input, &Actor::from_user(&user)).await?,
    ))
}

pub async fn transfer_stock(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(product_id): Path<Uuid>,
    Json(input): Json<TransferStockInput>,
) -> Result<Json<Product>, AppError> {
    Ok(Json(
        service::transfer_stock(&state, product_id, input, &Actor::from_user(&user)).await?,
    ))
}
