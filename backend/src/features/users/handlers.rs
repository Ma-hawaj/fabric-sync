use axum::{
    extract::{Path, State},
    Extension, Json,
};

use crate::{auth::AuthenticatedUser, error::AppError, state::AppState};

use crate::features::order_stages;

use super::{
    service,
    types::{SetUserStagesInput, User, UserStages},
};

pub async fn list_users(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
) -> Result<Json<Vec<User>>, AppError> {
    let mut users = service::list_users(&state).await?;
    if !user.has_any_role(&[crate::authorization::Role::Manager]) {
        for entry in &mut users {
            entry.email = None;
            entry.roles.clear();
            entry.groups.clear();
        }
    }
    Ok(Json(users))
}

pub async fn set_stages(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthenticatedUser>,
    Path(user_id): Path<String>,
    Json(input): Json<SetUserStagesInput>,
) -> Result<Json<UserStages>, AppError> {
    let stage_ids =
        order_stages::service::set_user_stages(&state, &user_id, &input.stage_ids).await?;
    Ok(Json(UserStages { user_id, stage_ids }))
}
