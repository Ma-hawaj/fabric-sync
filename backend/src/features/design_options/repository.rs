use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
};

use super::types::{DesignAsset, DesignOption};

// The illustration bytes are deliberately absent here: the list carries only
// `has_image` plus the URL that serves them, so the admin table and the
// pickers stay small. `image_url` is computed in SQL because `fetch_page`
// decodes rows straight into `DesignOption` with no post-processing hook.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            id,
            category,
            slug,
            label,
            cost::float8 AS cost,
            sort_order,
            is_active,
            is_default,
            (image IS NOT NULL) AS has_image,
            ('/design-options/' || id::text || '/image?v=' || image_version::text) AS image_url
        FROM design_options
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("category", ColumnDef::new("category", ColumnKind::Text)),
        ("slug", ColumnDef::new("slug", ColumnKind::Text)),
        ("label", ColumnDef::new("label", ColumnKind::Text)),
        (
            "sortOrder",
            ColumnDef::new("sort_order", ColumnKind::Number),
        ),
        ("isActive", ColumnDef::new("is_active", ColumnKind::Bool)),
        ("isDefault", ColumnDef::new("is_default", ColumnKind::Bool)),
        ("hasImage", ColumnDef::new("has_image", ColumnKind::Bool)),
    ],
    default_order: "category ASC, sort_order ASC, label ASC",
};

// Returns retired options too — the admin page lists them behind a status
// filter, and the pickers narrow to the active ones client-side.
pub async fn list_options(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<DesignOption>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn create_option(
    state: &AppState,
    category: &str,
    slug: &str,
    label: &str,
    sort_order: i32,
    image: Option<&[u8]>,
    image_mime: &str,
    cost: f64,
) -> Result<DesignOption, sqlx::Error> {
    sqlx::query_as!(
        DesignOption,
        r#"
        INSERT INTO design_options (category, slug, label, sort_order, image, image_mime, cost)
        VALUES ($1, $2, $3, $4, $5, $6, $7::float8)
        RETURNING id, category, slug, label, sort_order, is_active, is_default, cost::float8 AS "cost!",
            (image IS NOT NULL) AS "has_image!",
            ('/design-options/' || id::text || '/image?v=' || image_version::text) AS "image_url!"
        "#,
        category,
        slug,
        label,
        sort_order,
        image,
        image_mime,
        cost,
    )
    .fetch_one(state.db())
    .await
}

// COALESCE leaves any field the caller omitted untouched, so a partial update
// (e.g. just `is_active`) stays a single statement rather than a
// read-modify-write. The illustration is three-state via `touch_image`: false
// leaves it alone, true writes `image` (NULL clears it).
//
// Promoting an option to default clears the previous default in its category
// first, in the same transaction: the partial unique index allows only one,
// and the two writes must never be visible separately.
#[allow(clippy::too_many_arguments)]
pub async fn update_option(
    state: &AppState,
    option_id: Uuid,
    label: Option<&str>,
    sort_order: Option<i32>,
    is_active: Option<bool>,
    is_default: Option<bool>,
    touch_image: bool,
    image: Option<&[u8]>,
    image_mime: Option<&str>,
    cost: Option<f64>,
) -> Result<Option<DesignOption>, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    if is_default == Some(true) {
        sqlx::query!(
            r#"
            UPDATE design_options
            SET is_default = FALSE
            WHERE category = (SELECT category FROM design_options WHERE id = $1)
              AND id <> $1
              AND is_default
            "#,
            option_id,
        )
        .execute(&mut *tx)
        .await?;
    }

    let option = sqlx::query_as!(
        DesignOption,
        r#"
        UPDATE design_options
        SET label = COALESCE($2, label),
            sort_order = COALESCE($3, sort_order),
            is_active = COALESCE($4, is_active),
            is_default = COALESCE($5, is_default),
            image = CASE WHEN $6 THEN $7 ELSE image END,
            image_mime = CASE WHEN $6 THEN COALESCE($8, image_mime) ELSE image_mime END,
            image_version = CASE WHEN $6 THEN image_version + 1 ELSE image_version END,
            cost = COALESCE($9::float8, cost)
        WHERE id = $1
        RETURNING id, category, slug, label, sort_order, is_active, is_default, cost::float8 AS "cost!",
            (image IS NOT NULL) AS "has_image!",
            ('/design-options/' || id::text || '/image?v=' || image_version::text) AS "image_url!"
        "#,
        option_id,
        label,
        sort_order,
        is_active,
        is_default,
        touch_image,
        image,
        image_mime,
        cost,
    )
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(option)
}

/// Renumbers one category 1..n in the order of `ids`, in a single
/// transaction. The category's rows are locked first and compared against
/// `ids`: `None` means the two sets differ (an option was added, or the
/// caller sent another category's id), and nothing is written — so a stale
/// arrangement can never silently drop an option to the end or skip one.
pub async fn reorder_category(
    state: &AppState,
    category: &str,
    ids: &[Uuid],
) -> Result<Option<Vec<DesignOption>>, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    let mut current: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT id FROM design_options WHERE category = $1 FOR UPDATE",
        category,
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut requested = ids.to_vec();
    current.sort_unstable();
    requested.sort_unstable();
    if current != requested {
        return Ok(None);
    }

    let mut options = sqlx::query_as!(
        DesignOption,
        r#"
        UPDATE design_options AS d
        SET sort_order = o.position::int
        FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, position)
        WHERE d.id = o.id AND d.category = $1
        RETURNING d.id, d.category, d.slug, d.label, d.sort_order, d.is_active, d.is_default,
            d.cost::float8 AS "cost!",
            (d.image IS NOT NULL) AS "has_image!",
            ('/design-options/' || d.id::text || '/image?v=' || d.image_version::text) AS "image_url!"
        "#,
        category,
        ids,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    options.sort_by_key(|option| option.sort_order);
    Ok(Some(options))
}

pub async fn get_image(
    state: &AppState,
    option_id: Uuid,
) -> Result<Option<(Vec<u8>, String)>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT image, image_mime AS "image_mime!"
        FROM design_options
        WHERE id = $1
        "#,
        option_id,
    )
    .fetch_optional(state.db())
    .await?;

    Ok(row.and_then(|row| row.image.map(|image| (image, row.image_mime))))
}

/// The catalog rows the printed documents need for one invoice/order: every
/// stored design value resolved to its label plus illustration, in a single
/// batched query (the same batching pattern as `single_stock_locations`).
/// Values with no row simply miss from the map, and the documents fall back
/// to the compiled-in catalog and then to text-only — a legacy free-text
/// value like "Saudi" still prints.
pub async fn lookup_assets(
    state: &AppState,
    pairs: &[(String, String)],
) -> Result<Vec<DesignAsset>, sqlx::Error> {
    if pairs.is_empty() {
        return Ok(Vec::new());
    }

    let categories: Vec<String> = pairs.iter().map(|(category, _)| category.clone()).collect();
    let slugs: Vec<String> = pairs.iter().map(|(_, slug)| slug.clone()).collect();

    let rows = sqlx::query!(
        r#"
        SELECT category, slug, label, image, image_mime AS "image_mime!"
        FROM design_options
        WHERE (category, slug) IN (SELECT * FROM UNNEST($1::text[], $2::text[]))
        "#,
        &categories,
        &slugs,
    )
    .fetch_all(state.db())
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| DesignAsset {
            category: row.category,
            slug: row.slug,
            label: row.label,
            image: row.image,
            image_mime: row.image_mime,
        })
        .collect())
}
