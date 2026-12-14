use uuid::Uuid;

use crate::{
    error::AppError,
    features::users,
    list::{self, ListParams},
    state::AppState,
};

use super::{
    repository,
    types::{CreateOrderStageInput, OrderStage, UpdateOrderStageInput},
};

fn normalized_name(name: &str) -> Result<String, AppError> {
    let name = name.trim();

    if name.is_empty() {
        return Err(AppError::BadRequest(
            "stage name cannot be empty".to_string(),
        ));
    }

    Ok(name.to_string())
}

// Positions are 1-based so the number shown next to a stage reads as "first",
// "second", and so on. Gaps are fine — only the relative order is used.
fn validate_sort_order(sort_order: i32) -> Result<(), AppError> {
    if sort_order < 1 {
        return Err(AppError::BadRequest(
            "a stage position must be 1 or more".to_string(),
        ));
    }

    Ok(())
}

async fn load_stage(state: &AppState, stage_id: Uuid) -> Result<OrderStage, AppError> {
    repository::get_stage(state, stage_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order stage {stage_id} not found")))
}

/// Sets which stages a person can be assigned to, replacing their previous
/// set. The person must exist in the user directory; an unknown stage id is a
/// foreign-key violation, which surfaces as a 400.
pub async fn set_user_stages(
    state: &AppState,
    user_id: &str,
    stage_ids: &[Uuid],
) -> Result<Vec<Uuid>, AppError> {
    let known = users::service::list_users(state).await?;
    if !known.iter().any(|user| user.id == user_id) {
        return Err(AppError::NotFound(format!("user {user_id} not found")));
    }

    replace_user_stages(state, user_id, stage_ids).await
}

// The write half of `set_user_stages`, without the directory lookup, so tests
// can exercise it without Zitadel.
async fn replace_user_stages(
    state: &AppState,
    user_id: &str,
    stage_ids: &[Uuid],
) -> Result<Vec<Uuid>, AppError> {
    let mut stage_ids = stage_ids.to_vec();
    stage_ids.sort();
    stage_ids.dedup();

    let mut tx = state.db().begin().await?;
    repository::replace_user_stages(&mut tx, user_id, &stage_ids).await?;
    tx.commit().await?;

    tracing::info!(user_id = %user_id, stages = stage_ids.len(), "stage staff updated");

    Ok(stage_ids)
}

/// The stage flagged as the customer tracking page's "Stitching" milestone,
/// active or retired, if staff have flagged one.
pub(crate) async fn customer_milestone(state: &AppState) -> Result<Option<Uuid>, AppError> {
    Ok(repository::customer_milestone(state.db()).await?)
}

pub async fn list_stages(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<OrderStage>, AppError> {
    repository::list_stages(state, params).await
}

pub async fn create_stage(
    state: &AppState,
    input: CreateOrderStageInput,
) -> Result<OrderStage, AppError> {
    let name = normalized_name(&input.name)?;
    validate_sort_order(input.sort_order)?;

    let mut tx = state.db().begin().await?;
    if input.customer_milestone {
        repository::clear_other_milestones(&mut tx, None).await?;
    }
    let stage = repository::create_stage(
        &mut tx,
        &name,
        input.sort_order,
        input.requires_delivery,
        input.customer_milestone,
    )
    .await?;
    tx.commit().await?;

    tracing::info!(
        stage_id = %stage.id,
        name = %stage.name,
        "order stage catalog entry created"
    );

    load_stage(state, stage.id).await
}

pub async fn update_stage(
    state: &AppState,
    stage_id: Uuid,
    input: UpdateOrderStageInput,
) -> Result<OrderStage, AppError> {
    let name = input.name.as_deref().map(normalized_name).transpose()?;

    if let Some(sort_order) = input.sort_order {
        validate_sort_order(sort_order)?;
    }

    let mut tx = state.db().begin().await?;
    // Moving the milestone is a single toggle in the form: flagging this stage
    // unflags whichever stage had it.
    if input.customer_milestone == Some(true) {
        repository::clear_other_milestones(&mut tx, Some(stage_id)).await?;
    }
    repository::update_stage(
        &mut tx,
        stage_id,
        name.as_deref(),
        input.sort_order,
        input.requires_delivery,
        input.is_active,
        input.customer_milestone,
    )
    .await?
    .ok_or_else(|| AppError::NotFound(format!("order stage {stage_id} not found")))?;
    tx.commit().await?;

    tracing::info!(
        stage_id = %stage_id,
        is_active = ?input.is_active,
        sort_order = ?input.sort_order,
        "order stage catalog entry updated"
    );

    load_stage(state, stage_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalized_name_trims_surrounding_whitespace() {
        assert_eq!(normalized_name("  Cutting \n").unwrap(), "Cutting");
    }

    #[test]
    fn normalized_name_rejects_blank_names() {
        for name in ["", "   ", "\t\n"] {
            let error = normalized_name(name).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{name:?}");
        }
    }

    #[test]
    fn validate_sort_order_accepts_any_position_from_one_up() {
        assert!(validate_sort_order(1).is_ok());
        assert!(validate_sort_order(40).is_ok());
    }

    #[test]
    fn validate_sort_order_rejects_zero_and_negatives() {
        for sort_order in [0, -1, -12] {
            let error = validate_sort_order(sort_order).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{sort_order}");
        }
    }
}

#[cfg(test)]
mod db_tests {
    use serde_json::{from_value, json};
    use sqlx::PgPool;

    use super::*;
    use crate::test_support;

    #[sqlx::test]
    async fn user_stages_round_trip_and_survive_stage_edits(db: PgPool) {
        let state = test_support::state(db.clone(), None, None).await;
        let stage = |name: &str, sort_order: i32| {
            from_value::<CreateOrderStageInput>(json!({"name": name, "sortOrder": sort_order}))
                .unwrap()
        };
        let sewing = create_stage(&state, stage("Embroidery", 9)).await.unwrap();
        let pressing = create_stage(&state, stage("Pressing", 10)).await.unwrap();
        assert!(sewing.worker_ids.is_empty());

        let saved = replace_user_stages(&state, "u1", &[pressing.id, sewing.id, sewing.id])
            .await
            .unwrap();
        assert_eq!(saved.len(), 2);
        replace_user_stages(&state, "u2", &[sewing.id])
            .await
            .unwrap();

        // A partial stage edit leaves its staff alone.
        let retired = update_stage(
            &state,
            sewing.id,
            from_value(json!({"isActive": false})).unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(retired.worker_ids, vec!["u1", "u2"]);

        // Replacing one person's stages doesn't touch anyone else's.
        replace_user_stages(&state, "u1", &[]).await.unwrap();
        assert_eq!(
            load_stage(&state, sewing.id).await.unwrap().worker_ids,
            vec!["u2"]
        );
        assert!(load_stage(&state, pressing.id)
            .await
            .unwrap()
            .worker_ids
            .is_empty());

        let unknown = replace_user_stages(&state, "u1", &[Uuid::new_v4()])
            .await
            .unwrap_err();
        assert!(matches!(unknown, AppError::BadRequest(_)), "{unknown:?}");
    }

    #[sqlx::test]
    async fn flagging_a_milestone_moves_it_off_the_previous_stage(db: PgPool) {
        crate::seed::run_reference_data(&db).await.unwrap();
        let state = test_support::state(db.clone(), None, None).await;
        // The reference seed flags its stitching stage, and running it again
        // (as every startup does) neither duplicates nor moves the flag.
        crate::seed::run_reference_data(&db).await.unwrap();
        let seeded = repository::customer_milestone(&db).await.unwrap();
        assert!(seeded.is_some());

        let created = create_stage(
            &state,
            from_value(json!({"name": "Sewing", "sortOrder": 7, "customerMilestone": true}))
                .unwrap(),
        )
        .await
        .unwrap();
        assert!(created.customer_milestone);
        assert_eq!(
            repository::customer_milestone(&db).await.unwrap(),
            Some(created.id)
        );

        let moved = update_stage(
            &state,
            seeded.unwrap(),
            from_value(json!({"customerMilestone": true})).unwrap(),
        )
        .await
        .unwrap();
        assert!(moved.customer_milestone);
        assert!(
            !load_stage(&state, created.id)
                .await
                .unwrap()
                .customer_milestone
        );

        // A partial edit that doesn't mention the flag leaves it alone.
        let renamed = update_stage(
            &state,
            moved.id,
            from_value(json!({"name": "Sewing room"})).unwrap(),
        )
        .await
        .unwrap();
        assert!(renamed.customer_milestone);

        update_stage(
            &state,
            moved.id,
            from_value(json!({"customerMilestone": false})).unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(repository::customer_milestone(&db).await.unwrap(), None);
    }
}
