use axum::{
    routing::{get, patch},
    Router,
};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/material-families",
            get(handlers::list_families).post(handlers::create_family),
        )
        .route("/material-families/:id", patch(handlers::update_family))
}
