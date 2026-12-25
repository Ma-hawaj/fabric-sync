use uuid::Uuid;

use crate::{
    error::AppError,
    features::products,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
    stock_ledger::StockContext,
};

use super::{service::NewVariant, types::ProductFamily};

// Stock is summed per variant first, so several stock rows per variant can't
// multiply the variant counts.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            f.id,
            f.name,
            f.unit_price::float8 AS unit_price,
            count(p.id) AS variant_count,
            count(p.id) FILTER (WHERE p.unit_price IS NOT NULL) AS override_count,
            count(p.id) FILTER (WHERE p.is_active) AS active_variant_count,
            COALESCE(sum(stock.quantity), 0)::float8 AS total_quantity
        FROM product_families f
        LEFT JOIN products p ON p.family_id = f.id
        LEFT JOIN (
            SELECT product_id, sum(quantity) AS quantity
            FROM product_stock
            GROUP BY product_id
        ) stock ON stock.product_id = p.id
        GROUP BY f.id
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("name", ColumnDef::new("name", ColumnKind::Text)),
        (
            "unitPrice",
            ColumnDef::new("unit_price", ColumnKind::Number),
        ),
        (
            "variantCount",
            ColumnDef::new("variant_count", ColumnKind::Number),
        ),
        (
            "activeVariantCount",
            ColumnDef::new("active_variant_count", ColumnKind::Number),
        ),
        (
            "overrideCount",
            ColumnDef::new("override_count", ColumnKind::Number),
        ),
        (
            "totalQuantity",
            ColumnDef::new("total_quantity", ColumnKind::Number),
        ),
    ],
    default_order: "name ASC, id ASC",
};

pub async fn list_families(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<ProductFamily>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn get_family(
    state: &AppState,
    family_id: Uuid,
) -> Result<Option<ProductFamily>, AppError> {
    list::fetch_by_id(state.db(), &SPEC, family_id).await
}

/// Creates a family and, in the same transaction, its variants — a failing
/// variant (a duplicate SKU, a bad stock location) leaves no family behind.
pub async fn create_family(
    state: &AppState,
    name: &str,
    unit_price: f64,
    variants: &[NewVariant<'_>],
    context: &StockContext,
) -> Result<Uuid, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    let family_id = sqlx::query_scalar!(
        r#"INSERT INTO product_families (name, unit_price)
        VALUES ($1, $2::float8) RETURNING id"#,
        name,
        unit_price,
    )
    .fetch_one(&mut *tx)
    .await?;
    for variant in variants {
        products::repository::insert_product(
            &mut tx,
            &variant.name,
            variant.sku,
            Some(family_id),
            variant.input.unit_price,
            &variant.input.entries,
            context,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(family_id)
}

/// Renames and/or reprices a family, and optionally drops its variants' own
/// prices, as one transaction. `false` when there is no such family.
pub async fn update_family(
    state: &AppState,
    family_id: Uuid,
    name: Option<&str>,
    unit_price: Option<f64>,
    reset_overrides: bool,
) -> Result<bool, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    let found = sqlx::query!(
        r#"UPDATE product_families
        SET name = COALESCE($2, name), unit_price = COALESCE($3::float8, unit_price)
        WHERE id = $1"#,
        family_id,
        name,
        unit_price,
    )
    .execute(&mut *tx)
    .await?
    .rows_affected()
        > 0;
    if found && reset_overrides {
        sqlx::query!(
            "UPDATE products SET unit_price = NULL WHERE family_id = $1",
            family_id
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(found)
}
