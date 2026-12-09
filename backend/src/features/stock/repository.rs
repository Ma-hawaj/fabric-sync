use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
    stock_ledger::{self, StockContext},
};

use super::types::{StockMovement, StocktakeSheetRow};

// One row per movement. `item_kind`/`item_id` fold the two nullable item
// references into one so the history of either kind filters the same way.
// `invoice_reference` mirrors `invoices::types::reference`; `search_text`
// lets the item column's search match a SKU or family as well as the name.
// `created_on` is the calendar day, for the date-range filter.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            sm.id,
            sm.created_at,
            sm.created_at::date AS created_on,
            CASE WHEN sm.material_id IS NOT NULL THEN 'material' ELSE 'product' END AS item_kind,
            COALESCE(sm.material_id, sm.product_id) AS item_id,
            COALESCE(m.name, p.name) AS item_name,
            COALESCE(m.sku, p.sku) AS sku,
            f.name AS family,
            m.unit,
            sm.branch_id AS location_id,
            b.name AS location,
            sm.quantity_change::float8 AS quantity_change,
            sm.balance::float8 AS balance,
            sm.reason,
            sm.invoice_id,
            CASE WHEN i.id IS NOT NULL THEN
                CASE WHEN i.kind = 'repair' THEN 'REP-' ELSE 'INV-' END || i.invoice_number
            END AS invoice_reference,
            sm.invoice_item_id,
            sm.order_id,
            sm.return_line_id,
            sm.transfer_id,
            sm.stocktake_id,
            sm.actor_id,
            sm.actor_name,
            sm.note,
            concat_ws(' ', m.name, p.name, m.sku, p.sku, f.name) AS search_text
        FROM stock_movements sm
        LEFT JOIN materials m ON m.id = sm.material_id
        LEFT JOIN material_families f ON f.id = m.family_id
        LEFT JOIN products p ON p.id = sm.product_id
        JOIN branch b ON b.id = sm.branch_id
        LEFT JOIN invoices i ON i.id = sm.invoice_id
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("createdAt", ColumnDef::new("created_on", ColumnKind::Date)),
        ("itemKind", ColumnDef::new("item_kind", ColumnKind::Text)),
        ("itemId", ColumnDef::new("item_id", ColumnKind::Uuid)),
        (
            "itemName",
            ColumnDef::new("item_name", ColumnKind::Text).filtered_on("search_text"),
        ),
        (
            "locationId",
            ColumnDef::new("location_id", ColumnKind::Uuid),
        ),
        ("location", ColumnDef::new("location", ColumnKind::Text)),
        ("reason", ColumnDef::new("reason", ColumnKind::Text)),
        (
            "quantityChange",
            ColumnDef::new("quantity_change", ColumnKind::Number),
        ),
        ("balance", ColumnDef::new("balance", ColumnKind::Number)),
        ("actorName", ColumnDef::new("actor_name", ColumnKind::Text)),
        (
            "invoiceReference",
            ColumnDef::new("invoice_reference", ColumnKind::Text),
        ),
        ("invoiceId", ColumnDef::new("invoice_id", ColumnKind::Uuid)),
        (
            "transferId",
            ColumnDef::new("transfer_id", ColumnKind::Uuid),
        ),
        (
            "stocktakeId",
            ColumnDef::new("stocktake_id", ColumnKind::Uuid),
        ),
    ],
    default_order: "created_at DESC, id DESC",
};

pub async fn list_movements(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<StockMovement>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

/// Every material and active product with its quantity at one location.
/// Items with no stock row there are included (quantity 0, `stocked` false):
/// a count can turn up stock the system never recorded. Inactive products are
/// listed only where they still hold stock.
pub async fn stocktake_sheet(
    state: &AppState,
    location_id: Uuid,
) -> Result<Vec<StocktakeSheetRow>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"
        SELECT 'material' AS "item_kind!", m.id AS "item_id!", m.name AS "name!", m.sku,
            f.name AS family, m.unit AS "unit?",
            COALESCE(ms.quantity, 0)::float8 AS "system_quantity!",
            ms.reorder_level::float8 AS reorder_level,
            (ms.id IS NOT NULL) AS "stocked!"
        FROM materials m
        LEFT JOIN material_families f ON f.id = m.family_id
        LEFT JOIN material_stock ms ON ms.material_id = m.id AND ms.branch_id = $1
        UNION ALL
        SELECT 'product', p.id, p.name, p.sku, NULL, NULL,
            COALESCE(ps.quantity, 0)::float8, ps.reorder_level::float8, ps.id IS NOT NULL
        FROM products p
        LEFT JOIN product_stock ps ON ps.product_id = p.id AND ps.branch_id = $1
        WHERE p.is_active OR COALESCE(ps.quantity, 0) <> 0
        ORDER BY 1, 5 NULLS FIRST, 3, 2
        "#,
        location_id,
    )
    .fetch_all(state.db())
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| StocktakeSheetRow {
            item_kind: row.item_kind,
            item_id: row.item_id,
            name: row.name,
            sku: row.sku,
            family: row.family,
            unit: row.unit,
            system_quantity: row.system_quantity,
            reorder_level: row.reorder_level,
            stocked: row.stocked,
        })
        .collect())
}

/// An active location that holds stock, locked against being retired or
/// losing the capability while the caller writes to it.
pub async fn lock_stock_location(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        "SELECT id FROM branch WHERE id = $1 AND is_active AND holds_stock FOR SHARE",
        location_id
    )
    .fetch_optional(&mut **tx)
    .await?
    .is_some())
}

pub async fn location_holds_stock(
    state: &AppState,
    location_id: Uuid,
) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        "SELECT id FROM branch WHERE id = $1 AND holds_stock",
        location_id
    )
    .fetch_optional(state.db())
    .await?
    .is_some())
}

/// The live quantity, row-locked until the transaction ends so the count
/// can't race a sale. `None` when there is no stock row.
pub async fn lock_material_quantity(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
    location_id: Uuid,
) -> Result<Option<f64>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT quantity::float8 AS "quantity!" FROM material_stock
        WHERE material_id = $1 AND branch_id = $2 FOR UPDATE"#,
        material_id,
        location_id,
    )
    .fetch_optional(&mut **tx)
    .await
}

pub async fn lock_product_quantity(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
    location_id: Uuid,
) -> Result<Option<f64>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT quantity::float8 AS "quantity!" FROM product_stock
        WHERE product_id = $1 AND branch_id = $2 FOR UPDATE"#,
        product_id,
        location_id,
    )
    .fetch_optional(&mut **tx)
    .await
}

/// Sets (not adds to) a quantity; the ledger trigger records the difference.
pub async fn set_material_quantity(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
    location_id: Uuid,
    quantity: f64,
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        INSERT INTO material_stock (material_id, branch_id, quantity)
        VALUES ($1, $2, $3::float8)
        ON CONFLICT (material_id, branch_id) DO UPDATE SET quantity = EXCLUDED.quantity
        "#,
        material_id,
        location_id,
        quantity,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn set_product_quantity(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
    location_id: Uuid,
    quantity: f64,
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        INSERT INTO product_stock (product_id, branch_id, quantity)
        VALUES ($1, $2, $3::float8)
        ON CONFLICT (product_id, branch_id) DO UPDATE SET quantity = EXCLUDED.quantity
        "#,
        product_id,
        location_id,
        quantity,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_stocktake(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
    note: Option<&str>,
    counted_lines: i32,
    adjusted_lines: i32,
    actor_id: Option<&str>,
    actor_name: Option<&str>,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        INSERT INTO stocktakes (branch_id, note, counted_lines, adjusted_lines, actor_id, actor_name)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        "#,
        location_id,
        note,
        counted_lines,
        adjusted_lines,
        actor_id,
        actor_name,
    )
    .fetch_one(&mut **tx)
    .await
}

/// A level on a location with no stock row yet creates the row at 0 — the
/// item is then low there until stock arrives. Clearing a level never creates
/// a row. Neither touches `quantity`, so the ledger records nothing.
pub async fn set_material_reorder_level(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
    location_id: Uuid,
    level: Option<f64>,
) -> Result<(), sqlx::Error> {
    match level {
        Some(level) => sqlx::query!(
            r#"
            INSERT INTO material_stock (material_id, branch_id, quantity, reorder_level)
            VALUES ($1, $2, 0, $3::float8)
            ON CONFLICT (material_id, branch_id) DO UPDATE SET reorder_level = EXCLUDED.reorder_level
            "#,
            material_id,
            location_id,
            level,
        )
        .execute(&mut **tx)
        .await?,
        None => sqlx::query!(
            "UPDATE material_stock SET reorder_level = NULL WHERE material_id = $1 AND branch_id = $2",
            material_id,
            location_id,
        )
        .execute(&mut **tx)
        .await?,
    };
    Ok(())
}

pub async fn set_product_reorder_level(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
    location_id: Uuid,
    level: Option<f64>,
) -> Result<(), sqlx::Error> {
    match level {
        Some(level) => sqlx::query!(
            r#"
            INSERT INTO product_stock (product_id, branch_id, quantity, reorder_level)
            VALUES ($1, $2, 0, $3::float8)
            ON CONFLICT (product_id, branch_id) DO UPDATE SET reorder_level = EXCLUDED.reorder_level
            "#,
            product_id,
            location_id,
            level,
        )
        .execute(&mut **tx)
        .await?,
        None => sqlx::query!(
            "UPDATE product_stock SET reorder_level = NULL WHERE product_id = $1 AND branch_id = $2",
            product_id,
            location_id,
        )
        .execute(&mut **tx)
        .await?,
    };
    Ok(())
}
