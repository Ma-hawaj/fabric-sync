use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::Html,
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
    document, repair_document, service,
    types::{
        AssignStageInput, CollectOrderInput, CreateRepairsInput, CreatedRepairs,
        DismissSheetReprintsInput, MoveToStageInput, OrderDetail, OrderListItem, OrderSheets,
        OrderSheetsInput, ReceiveRepairInput, RecordSheetPrintsInput, RepairListItem,
        RepairMeasurementFixInput, SetStageInput, SoldProduct, UpdateOrderInput, UpdateRepairInput,
    },
};

pub async fn list_orders(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<OrderListItem>>, AppError> {
    Ok(Json(service::list_orders(&state, &params).await?))
}

pub async fn get_order(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
) -> Result<Json<OrderDetail>, AppError> {
    Ok(Json(service::get_order(&state, order_id).await?))
}

/// The printable order, as HTML. Fetched rather than navigated to — the client
/// writes it into an iframe and prints that — so it can carry an Authorization
/// header once there is one to carry.
pub async fn order_document(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
) -> Result<Html<String>, AppError> {
    Ok(Html(
        document::render_order_document(&state, order_id).await?,
    ))
}

/// The production sheets of several orders as one printable page.
pub async fn order_sheets(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Json(input): Json<OrderSheetsInput>,
) -> Result<Json<OrderSheets>, AppError> {
    Ok(Json(
        document::render_order_sheets(&state, &input.order_ids).await?,
    ))
}

/// Staff confirming that sheets came out of the printer: the browser can't tell
/// a print from a cancelled dialog, so rendering alone records nothing.
pub async fn record_sheet_prints(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<RecordSheetPrintsInput>,
) -> Result<StatusCode, AppError> {
    let actor = staff_actor(&user)?;
    service::record_sheet_prints(&state, input, actor).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Staff saying that orders changed after printing need no new sheet.
pub async fn dismiss_sheet_reprints(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<DismissSheetReprintsInput>,
) -> Result<StatusCode, AppError> {
    let actor = staff_actor(&user)?;
    service::dismiss_sheet_reprints(&state, input, actor).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The signed-in staff member's id. Money and invoices are never written under
/// a made-up or blank name.
fn staff_actor(user: &AuthenticatedUser) -> Result<&str, AppError> {
    user.subject()
        .filter(|subject| !subject.trim().is_empty())
        .ok_or_else(|| {
            AppError::Unauthorized("a user identity is required to record this change".into())
        })
}

pub async fn collect_order(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
    Json(input): Json<CollectOrderInput>,
) -> Result<Json<OrderListItem>, AppError> {
    let actor = user
        .subject()
        .filter(|subject| !subject.trim().is_empty())
        .ok_or_else(|| {
            AppError::Unauthorized("a user identity is required to record a collection".into())
        })?;
    Ok(Json(
        service::collect_order(&state, order_id, &input.payments, actor).await?,
    ))
}

pub async fn update_order(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
    Json(input): Json<UpdateOrderInput>,
) -> Result<Json<OrderListItem>, AppError> {
    Ok(Json(service::update_order(&state, order_id, input).await?))
}

pub async fn set_stage(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path((order_id, stage_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<SetStageInput>,
) -> Result<Json<OrderListItem>, AppError> {
    Ok(Json(
        service::set_stage(&state, order_id, stage_id, input).await?,
    ))
}

/// Moves an order straight to a stage, however many steps away it is.
pub async fn move_to_stage(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
    Json(input): Json<MoveToStageInput>,
) -> Result<Json<OrderListItem>, AppError> {
    Ok(Json(service::move_to_stage(&state, order_id, input).await?))
}

pub async fn set_assignee(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path((order_id, stage_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<AssignStageInput>,
) -> Result<Json<OrderListItem>, AppError> {
    Ok(Json(
        service::set_assignee(&state, order_id, stage_id, input).await?,
    ))
}

/// Books in everything one customer brought back, on a single invoice.
pub async fn create_repairs(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<CreateRepairsInput>,
) -> Result<Json<CreatedRepairs>, AppError> {
    let actor = staff_actor(&user)?;
    Ok(Json(service::create_repairs(&state, input, actor).await?))
}

pub async fn update_repair(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(repair_id): Path<Uuid>,
    Json(input): Json<UpdateRepairInput>,
) -> Result<Json<RepairListItem>, AppError> {
    crate::authorization::authorize_repair_update(user.roles(), &input)?;
    let actor = staff_actor(&user)?;
    Ok(Json(
        service::update_repair(&state, repair_id, input, actor).await?,
    ))
}

pub async fn mark_ready(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
    Json(input): Json<super::readiness::ConfirmInput>,
) -> Result<Json<super::readiness::ReadyResult>, AppError> {
    let invoice_id = super::readiness::invoice_for_order(state.db(), order_id).await?;
    Ok(Json(
        super::readiness::confirm(
            state.db(),
            invoice_id,
            Some(order_id),
            user.subject().unwrap_or("staff"),
            input.confirmed_at_pickup_branch,
        )
        .await?,
    ))
}

pub async fn reopen(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
    Json(input): Json<super::readiness::ReopenInput>,
) -> Result<Json<OrderListItem>, AppError> {
    super::readiness::reopen(
        state.db(),
        order_id,
        user.subject().unwrap_or("staff"),
        &input.reason,
    )
    .await?;
    Ok(Json(service::get_order(&state, order_id).await?.order))
}

/// Answers with no body: the undo is already committed, so a failed read of the
/// order must not report it as failed.
pub async fn undo_collection(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(order_id): Path<Uuid>,
    Json(input): Json<super::readiness::ReopenInput>,
) -> Result<StatusCode, AppError> {
    let actor = staff_actor(&user)?;
    super::readiness::undo_collection(state.db(), order_id, actor, &input.reason).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_all_repairs(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<RepairListItem>>, AppError> {
    Ok(Json(service::list_all_repairs(&state, &params).await?))
}

/// Premade products on past sales, for picking one to repair.
pub async fn list_sold_products(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<SoldProduct>>, AppError> {
    Ok(Json(service::list_sold_products(&state, &params).await?))
}

pub async fn receive_repair(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(repair_id): Path<Uuid>,
    Json(input): Json<ReceiveRepairInput>,
) -> Result<Json<RepairListItem>, AppError> {
    let actor = staff_actor(&user)?;
    Ok(Json(
        service::receive_repair(&state, repair_id, &input.payments, actor).await?,
    ))
}

pub async fn set_repair_measurement(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(repair_id): Path<Uuid>,
    Json(input): Json<RepairMeasurementFixInput>,
) -> Result<Json<RepairListItem>, AppError> {
    Ok(Json(
        service::set_repair_measurement(&state, repair_id, input.measurement).await?,
    ))
}

/// The printable repair slip for the workshop, as HTML: what is being fixed and
/// which measurements changed. The customer's money document is the repair
/// invoice, printed through the invoice document endpoint.
pub async fn repair_document(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(repair_id): Path<Uuid>,
) -> Result<Html<String>, AppError> {
    Ok(Html(
        repair_document::render_repair_document(&state, repair_id).await?,
    ))
}
