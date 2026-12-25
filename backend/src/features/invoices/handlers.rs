use axum::{
    extract::{Path, State},
    response::Html,
    Extension, Json,
};
use uuid::Uuid;

use crate::{
    auth::AuthenticatedUser,
    authorization::Role,
    error::AppError,
    list::{ListParams, Page},
    state::AppState,
    stock_ledger::Actor,
};

use super::{
    document, service,
    types::{
        CollectInvoiceInput, CollectedInvoice, CorrectPaymentInput, CorrectedPayment,
        CreateInvoiceInput, CreatedInvoice, InvoiceDetail, InvoiceEdit, InvoiceListItem,
        RecordPaymentInput, RecordedPayment, RemovePaymentInput,
    },
};

pub async fn list_invoices(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    params: ListParams,
) -> Result<Json<Page<InvoiceListItem>>, AppError> {
    Ok(Json(service::list_invoices(&state, &params).await?))
}

pub async fn get_invoice(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
) -> Result<Json<InvoiceDetail>, AppError> {
    Ok(Json(service::get_invoice(&state, invoice_id).await?))
}

/// The printable invoice, as HTML. Fetched rather than navigated to — the
/// client writes it into an iframe and prints that — so it can carry an
/// Authorization header once there is one to carry.
pub async fn invoice_document(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
) -> Result<Html<String>, AppError> {
    Ok(Html(
        document::render_invoice_document(&state, invoice_id).await?,
    ))
}

pub async fn create_invoice(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(input): Json<CreateInvoiceInput>,
) -> Result<Json<CreatedInvoice>, AppError> {
    financial_actor(&user)?;
    Ok(Json(
        service::create_invoice(&state, input, &Actor::from_user(&user)).await?,
    ))
}

/// The invoice as it was entered, for the edit form. Separate from the display
/// shape above, which drops the ids the form needs to put its pickers back.
pub async fn get_invoice_for_edit(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
) -> Result<Json<InvoiceEdit>, AppError> {
    Ok(Json(
        service::get_invoice_for_edit(&state, invoice_id).await?,
    ))
}

/// A full rebuild from a fresh copy of the create input. Production records are
/// carried onto the rebuilt lines; collected orders and returns/refunds still
/// block the edit — see service::update_invoice.
pub async fn update_invoice(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
    Json(input): Json<CreateInvoiceInput>,
) -> Result<Json<CreatedInvoice>, AppError> {
    // The edit history records "staff" when the token carries no subject;
    // the stock ledger is attributed the same way.
    let mut actor = Actor::from_user(&user);
    actor.id.get_or_insert_with(|| "staff".into());
    let may_edit_started_work = user.has_any_role(&[Role::Manager]);
    Ok(Json(
        service::update_invoice(&state, invoice_id, input, &actor, may_edit_started_work).await?,
    ))
}

/// The invoice's chronological history: creation, edits with field diffs, and
/// the payment/collection/return/refund ledger events.
pub async fn invoice_history(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
) -> Result<Json<Vec<super::history::InvoiceHistoryEntry>>, AppError> {
    Ok(Json(service::invoice_history(&state, invoice_id).await?))
}

pub async fn collect_invoice(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
    Json(input): Json<CollectInvoiceInput>,
) -> Result<Json<CollectedInvoice>, AppError> {
    let actor = financial_actor(&user)?;
    Ok(Json(
        service::collect_invoice(
            &state,
            invoice_id,
            input.payment_type,
            input.branch_id,
            actor,
        )
        .await?,
    ))
}

/// A till payment: money taken without collecting anything. See
/// service::record_payment.
pub async fn record_payment(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
    Json(input): Json<RecordPaymentInput>,
) -> Result<Json<RecordedPayment>, AppError> {
    let actor = financial_actor(&user)?;
    Ok(Json(
        service::record_payment(&state, invoice_id, input, actor).await?,
    ))
}

fn financial_actor(user: &AuthenticatedUser) -> Result<&str, AppError> {
    user.subject()
        .filter(|subject| !subject.trim().is_empty())
        .ok_or_else(|| {
            AppError::Unauthorized(
                "a user identity is required to record financial activity".into(),
            )
        })
}

/// A manager's correction of a recorded payment. See service::correct_payment.
pub async fn correct_payment(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path((invoice_id, payment_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<CorrectPaymentInput>,
) -> Result<Json<CorrectedPayment>, AppError> {
    let actor = financial_actor(&user)?;
    Ok(Json(
        service::correct_payment(&state, invoice_id, payment_id, input, actor).await?,
    ))
}

/// A manager's removal of a payment recorded by mistake. See
/// service::remove_payment.
pub async fn remove_payment(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path((invoice_id, payment_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<RemovePaymentInput>,
) -> Result<Json<CorrectedPayment>, AppError> {
    let actor = financial_actor(&user)?;
    Ok(Json(
        service::remove_payment(&state, invoice_id, payment_id, input, actor).await?,
    ))
}

pub async fn mark_ready(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Path(invoice_id): Path<Uuid>,
    Json(input): Json<crate::features::orders::readiness::ConfirmInput>,
) -> Result<Json<crate::features::orders::readiness::ReadyResult>, AppError> {
    Ok(Json(
        crate::features::orders::readiness::confirm(
            state.db(),
            invoice_id,
            None,
            user.subject().unwrap_or("staff"),
            input.confirmed_at_pickup_branch,
        )
        .await?,
    ))
}
