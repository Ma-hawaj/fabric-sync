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
        .route(
            "/orders/:id/repairs/:repairId",
            patch(handlers::update_repair),
        )
        .route(
            "/orders/:id/repairs/:repairId/receive",
            post(handlers::receive_repair),
        )
        .route(
            "/orders/:id/repairs/:repairId/measurement",
            put(handlers::set_repair_measurement),
        )
        .route(
            "/orders/:id/repairs/:repairId/document",
            get(handlers::repair_document),
        )
}
