use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::{Html, IntoResponse, Response},
};

use crate::{error::AppError, state::AppState};

use super::{page, service};

// The page changes as staff work, and it is reached by a secret link: never
// cached, never indexed, never sent on as a referrer.
const HEADERS: [(header::HeaderName, &str); 3] = [
    (header::CACHE_CONTROL, "no-store"),
    (
        header::HeaderName::from_static("x-robots-tag"),
        "noindex, nofollow",
    ),
    (header::REFERRER_POLICY, "no-referrer"),
];

pub async fn tracking_page(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<Response, AppError> {
    match service::invoice_tracking(&state, &token).await {
        Ok(tracking) => Ok((HEADERS, Html(page::render(&state, &tracking)?)).into_response()),
        // A customer gets a page, not the API's JSON error body.
        Err(AppError::NotFound(_)) => Ok((
            StatusCode::NOT_FOUND,
            HEADERS,
            Html(page::render_not_found(&state)?),
        )
            .into_response()),
        Err(error) => Err(error),
    }
}
