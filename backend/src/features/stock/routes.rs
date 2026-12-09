use axum::{
    routing::{get, post, put},
    Router,
};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/stock-movements", get(handlers::list_movements))
        .route("/stocktakes/sheet", get(handlers::stocktake_sheet))
        .route("/stocktakes", post(handlers::confirm_stocktake))
        .route(
            "/materials/:id/reorder-levels",
            put(handlers::set_material_reorder_levels),
        )
        .route(
            "/products/:id/reorder-levels",
            put(handlers::set_product_reorder_levels),
        )
}
