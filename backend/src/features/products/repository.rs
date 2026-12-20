use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
    stock_ledger::{self, StockContext},
};

use super::types::{Product, ProductGroup, StockEntryInput};

// Returns inactive products too — the products page lists them behind a status
// filter, and the invoice form narrows to the active ones itself. `status` is
// the token that filter sends.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            p.id,
            p.name,
            p.sku,
            COALESCE(p.unit_price, f.unit_price)::float8 AS unit_price,
            p.family_id,
            f.name AS family_name,
            p.unit_price IS NOT NULL AS price_overridden,
            p.is_active,
            CASE WHEN p.is_active THEN 'active' ELSE 'inactive' END AS status,
            COALESCE(sum(ps.quantity), 0)::float8 AS total_quantity,
            -- Low when any location is at or below its own reorder level.
            COALESCE(bool_or(ps.quantity <= ps.reorder_level), false) AS low_stock,
            COALESCE(
                array_agg(b.name ORDER BY b.name) FILTER (WHERE ps.id IS NOT NULL),
                ARRAY[]::text[]
            ) AS location_names,
            COALESCE(
                json_agg(
                    json_build_object(
                        'locationId', b.id,
                        'location', b.name,
                        'quantity', ps.quantity,
                        'reorderLevel', ps.reorder_level,
                        'lowStock', COALESCE(ps.quantity <= ps.reorder_level, false)
                    )
                    ORDER BY b.name
                ) FILTER (WHERE ps.id IS NOT NULL),
                '[]'
            ) AS locations
        FROM products p
        LEFT JOIN product_families f ON f.id = p.family_id
        LEFT JOIN product_stock ps ON ps.product_id = p.id
        LEFT JOIN branch b ON b.id = ps.branch_id
        GROUP BY p.id, f.id
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("name", ColumnDef::new("name", ColumnKind::Text)),
        ("sku", ColumnDef::new("sku", ColumnKind::Text)),
        (
            "unitPrice",
            ColumnDef::new("unit_price", ColumnKind::Number),
        ),
        ("familyId", ColumnDef::new("family_id", ColumnKind::Uuid)),
        (
            "familyName",
            ColumnDef::new("family_name", ColumnKind::Text),
        ),
        (
            "priceOverridden",
            ColumnDef::new("price_overridden", ColumnKind::Bool),
        ),
        ("isActive", ColumnDef::new("is_active", ColumnKind::Bool)),
        ("status", ColumnDef::new("status", ColumnKind::Text)),
        (
            "totalQuantity",
            ColumnDef::new("total_quantity", ColumnKind::Number),
        ),
        ("lowStock", ColumnDef::new("low_stock", ColumnKind::Bool)),
        (
            "locations",
            ColumnDef::new("location_names", ColumnKind::TextArray),
        ),
    ],
    default_order: "name ASC",
};

// The grouped products table: one row per product family plus one per
// product outside any family, so paging counts families rather than sizes.
// `search_text` carries the family name and every variant's name and SKU, so
// a search for a size finds its family; `name` filters on it but sorts on the
// name alone. Mirrors the inventory's material groups.
const GROUP_SPEC: ListSpec = ListSpec {
    base_sql: r#"
        WITH stock AS (
            SELECT COALESCE(p.family_id, p.id) AS group_id, b.id AS branch_id,
                b.name AS branch_name,
                sum(ps.quantity) AS quantity,
                -- A level is per product, so only an ungrouped product has
                -- one to show on its group row.
                max(ps.reorder_level) FILTER (WHERE p.family_id IS NULL) AS reorder_level,
                COALESCE(bool_or(ps.quantity <= ps.reorder_level), false) AS low_stock
            FROM product_stock ps
            JOIN products p ON p.id = ps.product_id
            JOIN branch b ON b.id = ps.branch_id
            GROUP BY 1, 2, 3
        ), group_stock AS (
            SELECT group_id,
                sum(quantity) AS total_quantity,
                array_agg(branch_name ORDER BY branch_name) AS location_names,
                json_agg(
                    json_build_object(
                        'locationId', branch_id,
                        'location', branch_name,
                        'quantity', quantity,
                        'reorderLevel', reorder_level,
                        'lowStock', low_stock
                    )
                    ORDER BY branch_name
                ) AS locations
            FROM stock
            GROUP BY group_id
        ), low AS (
            SELECT COALESCE(p.family_id, p.id) AS group_id,
                count(DISTINCT p.id) AS low_count
            FROM product_stock ps
            JOIN products p ON p.id = ps.product_id
            WHERE ps.quantity <= ps.reorder_level
            GROUP BY 1
        ), variants AS (
            SELECT family_id,
                count(*) AS variant_count,
                count(*) FILTER (WHERE unit_price IS NOT NULL) AS override_count,
                bool_or(is_active) AS any_active,
                string_agg(concat_ws(' ', name, sku), ' ') AS variant_text
            FROM products
            WHERE family_id IS NOT NULL
            GROUP BY family_id
        ), groups AS (
            SELECT f.id, 'family' AS kind, f.name, NULL::text AS sku,
                f.id AS family_id, f.unit_price,
                COALESCE(v.variant_count, 0) AS variant_count,
                COALESCE(v.override_count, 0) AS override_count,
                COALESCE(v.any_active, true) AS is_active,
                concat_ws(' ', f.name, v.variant_text) AS search_text
            FROM product_families f
            LEFT JOIN variants v ON v.family_id = f.id
            UNION ALL
            SELECT p.id, 'product', p.name, p.sku, NULL, p.unit_price, 0, 0,
                p.is_active, concat_ws(' ', p.name, p.sku)
            FROM products p
            WHERE p.family_id IS NULL
        )
        SELECT g.id, g.kind, g.name, g.sku, g.family_id,
            COALESCE(g.unit_price, 0)::float8 AS unit_price,
            g.variant_count, g.override_count, g.is_active,
            CASE WHEN g.is_active THEN 'active' ELSE 'inactive' END AS status,
            g.search_text,
            COALESCE(s.total_quantity, 0)::float8 AS total_quantity,
            COALESCE(s.location_names, ARRAY[]::text[]) AS location_names,
            COALESCE(s.locations, '[]') AS locations,
            COALESCE(l.low_count, 0) AS low_stock_count,
            COALESCE(l.low_count, 0) > 0 AS low_stock
        FROM groups g
        LEFT JOIN group_stock s ON s.group_id = g.id
        LEFT JOIN low l ON l.group_id = g.id
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("kind", ColumnDef::new("kind", ColumnKind::Text)),
        (
            "name",
            ColumnDef::new("name", ColumnKind::Text).filtered_on("search_text"),
        ),
        (
            "unitPrice",
            ColumnDef::new("unit_price", ColumnKind::Number),
        ),
        (
            "variantCount",
            ColumnDef::new("variant_count", ColumnKind::Number),
        ),
        ("isActive", ColumnDef::new("is_active", ColumnKind::Bool)),
        ("status", ColumnDef::new("status", ColumnKind::Text)),
        (
            "totalQuantity",
            ColumnDef::new("total_quantity", ColumnKind::Number),
        ),
        ("lowStock", ColumnDef::new("low_stock", ColumnKind::Bool)),
        (
            "locations",
            ColumnDef::new("location_names", ColumnKind::TextArray),
        ),
    ],
    default_order: "name ASC, id ASC",
};

pub async fn list_groups(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<ProductGroup>, AppError> {
    list::fetch_page(state.db(), &GROUP_SPEC, params).await
}

/// Every variant of the given families, through the products list's own base
/// query so a variant reads the same in both. One query per page. Sizes keep
/// the order they were created in (S, M, L, XL — not alphabetical), which the
/// uuidv7 id gives for free.
pub async fn variants_of(state: &AppState, family_ids: &[Uuid]) -> Result<Vec<Product>, AppError> {
    if family_ids.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!(
        "WITH base AS ({}) SELECT * FROM base WHERE family_id = ANY($1) ORDER BY id",
        SPEC.base_sql
    );
    Ok(sqlx::query_as::<_, Product>(&sql)
        .bind(family_ids)
        .fetch_all(state.db())
        .await?)
}

pub async fn list_products(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<Product>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn get_product(state: &AppState, product_id: Uuid) -> Result<Option<Product>, AppError> {
    list::fetch_by_id(state.db(), &SPEC, product_id).await
}

pub(crate) async fn upsert_stock(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    for entry in entries {
        stock_ledger::attribute(tx, context).await?;
        sqlx::query!(
            r#"
            INSERT INTO product_stock (product_id, branch_id, quantity)
            VALUES ($1, $2, $3::float8)
            ON CONFLICT (product_id, branch_id)
            DO UPDATE SET quantity = product_stock.quantity + EXCLUDED.quantity
            "#,
            product_id,
            entry.location_id,
            entry.quantity,
        )
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

/// Tx-scoped so a family can be created together with its variants.
pub(crate) async fn insert_product(
    tx: &mut sqlx::PgTransaction<'_>,
    name: &str,
    sku: Option<&str>,
    family_id: Option<Uuid>,
    unit_price: Option<f64>,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<Uuid, sqlx::Error> {
    let product_id = sqlx::query_scalar!(
        r#"
        INSERT INTO products (name, sku, family_id, unit_price)
        VALUES ($1, $2, $3, $4::float8)
        RETURNING id
        "#,
        name,
        sku,
        family_id,
        unit_price,
    )
    .fetch_one(&mut **tx)
    .await?;

    upsert_stock(tx, product_id, entries, context).await?;

    Ok(product_id)
}

pub async fn create_product(
    state: &AppState,
    name: &str,
    sku: Option<&str>,
    family_id: Option<Uuid>,
    unit_price: Option<f64>,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<Uuid, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    let product_id =
        insert_product(&mut tx, name, sku, family_id, unit_price, entries, context).await?;
    tx.commit().await?;
    Ok(product_id)
}

/// The price and family a product has now, read under a row lock so an
/// update can check the result before writing it.
pub struct PricingState {
    pub family_id: Option<Uuid>,
    pub own_price: Option<f64>,
}

pub async fn pricing_for_update(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
) -> Result<Option<PricingState>, sqlx::Error> {
    sqlx::query_as!(
        PricingState,
        r#"SELECT family_id, unit_price::float8 AS own_price
        FROM products WHERE id = $1 FOR UPDATE"#,
        product_id,
    )
    .fetch_optional(&mut **tx)
    .await
}

// COALESCE leaves any field the caller omitted untouched, so a partial update
// (e.g. just `is_active`) stays a single statement. `sku` needs the extra arm
// because an omitted sku is `NULL` and must keep the stored value, while an
// explicit empty string means "clear it". The family and the own price are
// resolved by the service, which passes their final values.
pub async fn update_product(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
    name: Option<&str>,
    sku: Option<&str>,
    family_id: Option<Uuid>,
    unit_price: Option<f64>,
    is_active: Option<bool>,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE products
        SET name = COALESCE($2, name),
            sku = CASE
                WHEN $3::text IS NULL THEN sku
                WHEN $3 = '' THEN NULL
                ELSE $3
            END,
            family_id = $4,
            unit_price = $5::float8,
            is_active = COALESCE($6, is_active)
        WHERE id = $1
        "#,
        product_id,
        name,
        sku,
        family_id,
        unit_price,
        is_active,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// What each product sells at: its own price, else its family's. Package
/// pricing reads this, so it agrees with the list's `unitPrice`.
pub async fn effective_prices(
    tx: &mut sqlx::PgTransaction<'_>,
    product_ids: &[Uuid],
) -> Result<std::collections::HashMap<Uuid, f64>, sqlx::Error> {
    if product_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    Ok(sqlx::query!(
        r#"
        SELECT p.id, COALESCE(p.unit_price, f.unit_price)::float8 AS "unit_price!"
        FROM products p
        LEFT JOIN product_families f ON f.id = p.family_id
        WHERE p.id = ANY($1)
        "#,
        product_ids,
    )
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .map(|row| (row.id, row.unit_price))
    .collect())
}

pub async fn add_stock(
    state: &AppState,
    product_id: Uuid,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    let mut tx = state.db().begin().await?;

    upsert_stock(&mut tx, product_id, entries, context).await?;

    tx.commit().await?;

    Ok(())
}

// Tx-scoped so invoice creation can sell a product inside its own transaction,
// the way customers::repository's insert fns are shared with invoices.
//
// The guard is in the WHERE clause rather than a read-then-write, which makes
// the check and the decrement one atomic statement: concurrent sales of the
// last unit can't both succeed. `None` means the product has no stock row at
// that location, or not enough of it. The name comes back because the caller
// records it as the invoice line's description.
pub async fn decrement_stock(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
    branch_id: Uuid,
    quantity: f64,
    context: &StockContext,
) -> Result<Option<String>, sqlx::Error> {
    stock_ledger::attribute(tx, context).await?;
    sqlx::query_scalar!(
        r#"
        UPDATE product_stock ps
        SET quantity = ps.quantity - $3::float8
        FROM products p
        WHERE ps.product_id = $1
          AND ps.branch_id = $2
          AND ps.quantity >= $3::float8
          AND p.id = ps.product_id
        RETURNING p.name
        "#,
        product_id,
        branch_id,
        quantity,
    )
    .fetch_optional(&mut **tx)
    .await
}

// Only used to name a product in an out-of-stock message, so it runs on the
// failure path rather than being joined into the sale itself.
pub async fn product_name(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT name
        FROM products
        WHERE id = $1
        "#,
        product_id,
    )
    .fetch_optional(&mut **tx)
    .await
}
