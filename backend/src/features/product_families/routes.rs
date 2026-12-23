use axum::{
    routing::{get, patch},
    Router,
};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/product-families",
            get(handlers::list_families).post(handlers::create_family),
        )
        .route("/product-families/:id", patch(handlers::update_family))
}
