use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
};

use super::types::{OrderStage, OrderStageRecord};

// `applies_to` and `status` exist only to be filtered on: the page offers them
// as multi-selects over what are really booleans, so the projection happens
// here rather than in the filter layer, mirroring `locations`'s `uses`/
// `status`. Their tokens are what the frontend's filter options carry as
// values.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            id,
            name,
            sort_order,
            requires_delivery,
            is_active,
            customer_milestone,
            CASE WHEN requires_delivery THEN 'deliveriesOnly' ELSE 'everyOrder' END AS applies_to,
            CASE WHEN is_active THEN 'active' ELSE 'retired' END AS status,
            COALESCE(
                (
                    SELECT json_agg(w.user_id ORDER BY w.user_id)
                    FROM order_stage_workers w
                    WHERE w.stage_id = order_stages.id
                ),
                '[]'::json
            ) AS worker_ids
        FROM order_stages
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("name", ColumnDef::new("name", ColumnKind::Text)),
        (
            "sortOrder",
            ColumnDef::new("sort_order", ColumnKind::Number),
        ),
        (
            "requiresDelivery",
            ColumnDef::new("requires_delivery", ColumnKind::Bool),
        ),
        ("isActive", ColumnDef::new("is_active", ColumnKind::Bool)),
        (
            "customerMilestone",
            ColumnDef::new("customer_milestone", ColumnKind::Bool),
        ),
        ("appliesTo", ColumnDef::new("applies_to", ColumnKind::Text)),
        ("status", ColumnDef::new("status", ColumnKind::Text)),
    ],
    default_order: "sort_order ASC, name ASC",
};

// Returns retired stages too — the order stages page lists them behind a status
// filter, and the order checklist narrows to the active ones itself.
pub async fn list_stages(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<OrderStage>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn get_stage(state: &AppState, stage_id: Uuid) -> Result<Option<OrderStage>, AppError> {
    list::fetch_by_id(state.db(), &SPEC, stage_id).await
}

/// Replaces the set of stages one person can work on.
pub async fn replace_user_stages(
    tx: &mut sqlx::PgTransaction<'_>,
    user_id: &str,
    stage_ids: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "DELETE FROM order_stage_workers WHERE user_id = $1",
        user_id
    )
    .execute(&mut **tx)
    .await?;

    sqlx::query!(
        r#"
        INSERT INTO order_stage_workers (stage_id, user_id)
        SELECT stage_id, $2 FROM unnest($1::uuid[]) AS stage_id
        "#,
        stage_ids,
        user_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn create_stage(
    tx: &mut sqlx::PgTransaction<'_>,
    name: &str,
    sort_order: i32,
    requires_delivery: bool,
    customer_milestone: bool,
) -> Result<OrderStageRecord, sqlx::Error> {
    sqlx::query_as!(
        OrderStageRecord,
        r#"
        INSERT INTO order_stages (name, sort_order, requires_delivery, customer_milestone)
        VALUES ($1, $2, $3, $4)
        RETURNING id, name, sort_order, requires_delivery, is_active, customer_milestone
        "#,
        name,
        sort_order,
        requires_delivery,
        customer_milestone,
    )
    .fetch_one(&mut **tx)
    .await
}

// COALESCE leaves any field the caller omitted untouched, so a partial update
// (e.g. just `is_active`) stays a single statement rather than a
// read-modify-write.
pub async fn update_stage(
    tx: &mut sqlx::PgTransaction<'_>,
    stage_id: Uuid,
    name: Option<&str>,
    sort_order: Option<i32>,
    requires_delivery: Option<bool>,
    is_active: Option<bool>,
    customer_milestone: Option<bool>,
) -> Result<Option<OrderStageRecord>, sqlx::Error> {
    sqlx::query_as!(
        OrderStageRecord,
        r#"
        UPDATE order_stages
        SET name = COALESCE($2, name),
            sort_order = COALESCE($3, sort_order),
            requires_delivery = COALESCE($4, requires_delivery),
            is_active = COALESCE($5, is_active),
            customer_milestone = COALESCE($6, customer_milestone)
        WHERE id = $1
        RETURNING id, name, sort_order, requires_delivery, is_active, customer_milestone
        "#,
        stage_id,
        name,
        sort_order,
        requires_delivery,
        is_active,
        customer_milestone,
    )
    .fetch_optional(&mut **tx)
    .await
}

/// Clears the customer milestone flag from every stage but `keep`, so the
/// caller can then set it on `keep` without tripping the one-milestone index.
/// Locks the flagged row first, so two concurrent moves serialise here rather
/// than one failing on the index.
pub async fn clear_other_milestones(
    tx: &mut sqlx::PgTransaction<'_>,
    keep: Option<Uuid>,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE order_stages
        SET customer_milestone = FALSE
        WHERE customer_milestone AND id IS DISTINCT FROM $1
        "#,
        keep,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// The stage flagged as the customer tracking milestone, active or retired.
pub async fn customer_milestone(db: &sqlx::PgPool) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!("SELECT id FROM order_stages WHERE customer_milestone")
        .fetch_optional(db)
        .await
}
