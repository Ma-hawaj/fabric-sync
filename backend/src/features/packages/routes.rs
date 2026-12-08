use axum::{routing::get, Router};

use crate::state::AppState;

use super::handlers;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/packages",
            get(handlers::list_packages).post(handlers::create_package),
        )
        .route(
            "/packages/:id",
            get(handlers::get_package).patch(handlers::update_package),
        )
}
