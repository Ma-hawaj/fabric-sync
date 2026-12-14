use axum::{routing::get, Router};

use crate::state::AppState;

use super::handlers;

/// Served without auth: the customer opening the link has no account, and
/// the token in the path is the whole credential. Merged in `app.rs` without
/// the `require_auth` layer.
pub fn public_router() -> Router<AppState> {
    Router::new().route("/track/:token", get(handlers::tracking_page))
}
