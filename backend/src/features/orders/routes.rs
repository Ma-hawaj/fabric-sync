use axum::{
    routing::{get, patch, post, put},
    Router,
};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/orders", get(handlers::list_orders))
        .route(
            "/orders/:id",
            get(handlers::get_order).patch(handlers::update_order),
        )
        // The printable order, as a self-contained HTML page. Separate from the
        // JSON above because it is rendered server-side: the same markup a
        // browser prints to PDF today is what an unattended PDF renderer will
        // be handed later.
        .route("/orders/:id/document", get(handlers::order_document))
        // Sheets for several orders at once, with what is needed to confirm
        // afterwards that they printed. A POST only because the ids can be too
        // many for a query string; it changes nothing.
        .route("/orders/sheets", post(handlers::order_sheets))
        .route("/orders/sheet-prints", post(handlers::record_sheet_prints))
        .route(
            "/orders/sheet-dismissals",
            post(handlers::dismiss_sheet_reprints),
        )
        .route("/orders/:id/collect", post(handlers::collect_order))
        .route(
            "/orders/:id/undo-collection",
            post(handlers::undo_collection),
        )
        .route("/orders/:id/ready", post(handlers::mark_ready))
        .route("/orders/:id/reopen", post(handlers::reopen))
        .route("/orders/:id/stages/:stageId", post(handlers::set_stage))
        .route("/orders/:id/current-stage", put(handlers::move_to_stage))
        .route(
            "/orders/:id/stages/:stageId/assignee",
            put(handlers::set_assignee),
        )
        .route(
            "/repairs",
            get(handlers::list_all_repairs).post(handlers::create_repairs),
        )
        .route("/repairs/products", get(handlers::list_sold_products))
        .route("/repairs/:repairId", patch(handlers::update_repair))
        .route("/repairs/:repairId/receive", post(handlers::receive_repair))
        .route(
            "/repairs/:repairId/measurement",
            put(handlers::set_repair_measurement),
        )
        .route(
            "/repairs/:repairId/document",
            get(handlers::repair_document),
        )
}
