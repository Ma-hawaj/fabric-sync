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

// Trimmed, blank-free and deduplicated, in a stable order so a resubmitted
// form writes the same rows.
fn normalized_worker_ids(worker_ids: &[String]) -> Result<Vec<String>, AppError> {
    let mut ids = Vec::with_capacity(worker_ids.len());
    for id in worker_ids {
        let id = id.trim();
        if id.is_empty() {
            return Err(AppError::BadRequest(
                "a staff member id cannot be empty".to_string(),
            ));
        }
        ids.push(id.to_string());
    }
    ids.sort();
    ids.dedup();
    Ok(ids)
}

// Every id must name a person in the user directory, the same check
// `orders::service::set_assignee` makes. An empty list needs no lookup.
async fn validated_worker_ids(
    state: &AppState,
    worker_ids: &[String],
) -> Result<Vec<String>, AppError> {
    let ids = normalized_worker_ids(worker_ids)?;
    if ids.is_empty() {
        return Ok(ids);
    }

    let known = users::service::list_users(state).await?;
    if let Some(unknown) = ids
        .iter()
        .find(|id| !known.iter().any(|user| &user.id == *id))
    {
        return Err(AppError::BadRequest(format!("unknown user {unknown}")));
    }

    Ok(ids)
}

async fn load_stage(state: &AppState, stage_id: Uuid) -> Result<OrderStage, AppError> {
    repository::get_stage(state, stage_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("order stage {stage_id} not found")))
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

    let worker_ids = validated_worker_ids(state, &input.worker_ids).await?;

    let mut tx = state.db().begin().await?;
    let stage =
        repository::create_stage(&mut tx, &name, input.sort_order, input.requires_delivery).await?;
    repository::replace_workers(&mut tx, stage.id, &worker_ids).await?;
    tx.commit().await?;

    tracing::info!(
        stage_id = %stage.id,
        name = %stage.name,
        workers = worker_ids.len(),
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

    let worker_ids = match &input.worker_ids {
        Some(ids) => Some(validated_worker_ids(state, ids).await?),
        None => None,
    };

    let mut tx = state.db().begin().await?;
    repository::update_stage(
        &mut tx,
        stage_id,
        name.as_deref(),
        input.sort_order,
        input.requires_delivery,
        input.is_active,
    )
    .await?
    .ok_or_else(|| AppError::NotFound(format!("order stage {stage_id} not found")))?;
    if let Some(worker_ids) = &worker_ids {
        repository::replace_workers(&mut tx, stage_id, worker_ids).await?;
    }
    tx.commit().await?;

    tracing::info!(
        stage_id = %stage_id,
        is_active = ?input.is_active,
        sort_order = ?input.sort_order,
        workers = ?worker_ids.as_ref().map(Vec::len),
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
    fn normalized_worker_ids_trims_sorts_and_dedupes() {
        let ids = ["  b ", "a", "b"].map(String::from);
        assert_eq!(normalized_worker_ids(&ids).unwrap(), vec!["a", "b"]);
    }

    #[test]
    fn normalized_worker_ids_rejects_blank_ids() {
        let error = normalized_worker_ids(&["a".to_string(), " ".to_string()]).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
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
    async fn worker_lists_round_trip_and_survive_partial_updates(db: PgPool) {
        let state = test_support::state(db.clone(), None, None).await;
        let stage = create_stage(
            &state,
            from_value(json!({"name": "Embroidery", "sortOrder": 9})).unwrap(),
        )
        .await
        .unwrap();
        assert!(stage.worker_ids.is_empty());

        // Workers are written directly: validating ids would call Zitadel.
        sqlx::query("INSERT INTO order_stage_workers(stage_id,user_id) VALUES($1,'u1'),($1,'u2')")
            .bind(stage.id)
            .execute(&db)
            .await
            .unwrap();

        let retired = update_stage(
            &state,
            stage.id,
            from_value(json!({"isActive": false})).unwrap(),
        )
        .await
        .unwrap();
        assert!(!retired.is_active);
        assert_eq!(retired.worker_ids, vec!["u1", "u2"]);

        let cleared = update_stage(
            &state,
            stage.id,
            from_value(json!({"workerIds": []})).unwrap(),
        )
        .await
        .unwrap();
        assert!(cleared.worker_ids.is_empty());
    }
}
