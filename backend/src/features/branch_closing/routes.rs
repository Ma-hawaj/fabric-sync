use axum::{
    routing::{get, patch, post},
    Router,
};

use super::handlers;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/branch-closing", get(handlers::get_report))
        .route("/branch-closing/status", get(handlers::get_status))
        .route("/branch-closing/settings", patch(handlers::update_settings))
        .route("/branch-closing/openings", post(handlers::save_opening))
        .route(
            "/branch-closing/openings/:id/corrections",
            post(handlers::correct_opening),
        )
        .route("/branch-closing/expenses", post(handlers::record_expense))
        .route(
            "/branch-closing/expenses/:id/void",
            post(handlers::void_expense),
        )
        .route("/branch-closing/closures", post(handlers::close_day))
        .route(
            "/branch-closing/closures/:id/reopen",
            post(handlers::reopen_day),
        )
}
