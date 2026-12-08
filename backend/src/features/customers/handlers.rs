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
    types::{CreateCustomerInput, CreateMeasurementInput, Customer, UpdateCustomerInput},
};

pub async fn list_customers(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<Customer>>, AppError> {
    let _subject = user.subject();
    let _client_id = user.client_id();
    let _scopes = user.scopes();

    Ok(Json(service::list_customers(&state, &params).await?))
}

pub async fn get_customer(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(customer_id): Path<Uuid>,
) -> Result<Json<Customer>, AppError> {
    Ok(Json(service::get_customer(&state, customer_id).await?))
}

pub async fn create_customer(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Json(input): Json<CreateCustomerInput>,
) -> Result<Json<Customer>, AppError> {
    Ok(Json(service::create_customer(&state, input).await?))
}

pub async fn update_customer(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(customer_id): Path<Uuid>,
    Json(input): Json<UpdateCustomerInput>,
) -> Result<Json<Customer>, AppError> {
    Ok(Json(
        service::update_customer(&state, customer_id, input).await?,
    ))
}

pub async fn add_measurement(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(customer_id): Path<Uuid>,
    Json(input): Json<CreateMeasurementInput>,
) -> Result<Json<Customer>, AppError> {
    Ok(Json(
        service::add_measurement(&state, customer_id, input).await?,
    ))
}
