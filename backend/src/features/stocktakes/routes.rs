use axum::{
    routing::{delete, get, post, put},
    Router,
};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/stocktakes",
            get(handlers::list_stocktakes).post(handlers::start_stocktake),
        )
        .route("/stocktakes/:id", get(handlers::get_stocktake))
        .route("/stocktakes/:id/items", get(handlers::list_sheet))
        .route("/stocktakes/:id/lines", put(handlers::save_count))
        .route(
            "/stocktakes/:id/lines/:kind/:item_id",
            delete(handlers::clear_count),
        )
        .route("/stocktakes/:id/preview", get(handlers::preview_stocktake))
        .route("/stocktakes/:id/confirm", post(handlers::confirm_stocktake))
        .route("/stocktakes/:id/abandon", post(handlers::abandon_stocktake))
}
