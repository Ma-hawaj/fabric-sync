use axum::{
    routing::{get, put},
    Router,
};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/stock-movements", get(handlers::list_movements))
        .route(
            "/materials/:id/reorder-levels",
            put(handlers::set_material_reorder_levels),
        )
        .route(
            "/products/:id/reorder-levels",
            put(handlers::set_product_reorder_levels),
        )
}
