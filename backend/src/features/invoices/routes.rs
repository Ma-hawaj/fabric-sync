use axum::{
    routing::{get, patch, post},
    Router,
};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/invoices",
            get(handlers::list_invoices).post(handlers::create_invoice),
        )
        .route(
            "/invoices/:id",
            get(handlers::get_invoice).put(handlers::update_invoice),
        )
        .route("/invoices/:id/edit", get(handlers::get_invoice_for_edit))
        .route("/invoices/:id/history", get(handlers::invoice_history))
        // The printable document, as a self-contained HTML page. Separate from
        // the JSON above because it is rendered server-side: the same markup a
        // browser prints to PDF today is what an unattended PDF renderer will
        // be handed later.
        .route("/invoices/:id/document", get(handlers::invoice_document))
        .route("/invoices/:id/collect", post(handlers::collect_invoice))
        .route("/invoices/:id/ready", post(handlers::mark_ready))
        // A till payment taken without collecting anything — an extra advance
        // or the remainder after everything was collected. Separate from
        // collect because no order changes state.
        .route("/invoices/:id/payments", post(handlers::record_payment))
        // Manager corrections: fix a payment's amount or method, or remove
        // one recorded by mistake. Each keeps an audit row with a reason.
        .route(
            "/invoices/:id/payments/:paymentId",
            patch(handlers::correct_payment).delete(handlers::remove_payment),
        )
}
