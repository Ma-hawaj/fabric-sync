use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
    stock_ledger::{self, Actor, Reason, StockContext},
};

use super::types::{
    Material, MaterialGroup, MaterialPrices, StockEntryInput, TransferStockInput,
    UpdateMaterialInput,
};

// `total_quantity` and `location_names` mirror what the inventory table derives
// per row in the browser. They are computed by the same `GROUP BY` that builds
// the JSON, so filtering and sorting on them costs nothing extra.
//
// Prices are the effective ones: a colour's own price wins, otherwise its
// family's (both are all-or-nothing, so coalescing column by column never
// mixes the two). `price_overridden` tells a family colour with its own price
// apart from one following the family. Keep `effective_prices` below in
// step with this rule.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            m.id,
            m.name,
            m.sku,
            m.unit,
            m.family_id,
            f.name AS family,
            COALESCE(m.junior_price, f.junior_price)::float8 AS junior_price,
            COALESCE(m.normal_price, f.normal_price)::float8 AS normal_price,
            COALESCE(m.large_price, f.large_price)::float8 AS large_price,
            (m.family_id IS NOT NULL AND m.normal_price IS NOT NULL) AS price_overridden,
            -- What the inventory table's name search reads for one colour:
            -- its family's name, its own name and its SKU (`GROUP_SPEC`'s
            -- `search_text` is the same per family). The export re-checks
            -- each colour of a matched family against it.
            concat_ws(' ', f.name, m.name, m.sku) AS search_text,
            COALESCE(sum(ms.quantity), 0)::float8 AS total_quantity,
            -- Low when any location is at or below its own reorder level.
            COALESCE(bool_or(ms.quantity <= ms.reorder_level), false) AS low_stock,
            COALESCE(
                array_agg(b.name ORDER BY b.name) FILTER (WHERE ms.id IS NOT NULL),
                ARRAY[]::text[]
            ) AS location_names,
            COALESCE(
                json_agg(
                    json_build_object(
                        'locationId', b.id,
                        'location', b.name,
                        'quantity', ms.quantity,
                        'reorderLevel', ms.reorder_level,
                        'lowStock', COALESCE(ms.quantity <= ms.reorder_level, false),
                        'isActive', b.is_active,
                        'holdsStock', b.holds_stock
                    )
                    ORDER BY b.name
                ) FILTER (WHERE ms.id IS NOT NULL),
                '[]'
            ) AS locations
        FROM materials m
        LEFT JOIN material_families f ON f.id = m.family_id
        LEFT JOIN material_stock ms ON ms.material_id = m.id
        LEFT JOIN branch b ON b.id = ms.branch_id
        GROUP BY m.id, f.id
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("name", ColumnDef::new("name", ColumnKind::Text)),
        ("sku", ColumnDef::new("sku", ColumnKind::Text)),
        ("unit", ColumnDef::new("unit", ColumnKind::Text)),
        ("familyId", ColumnDef::new("family_id", ColumnKind::Uuid)),
        ("family", ColumnDef::new("family", ColumnKind::Text)),
        (
            "searchText",
            ColumnDef::new("search_text", ColumnKind::Text),
        ),
        (
            "normalPrice",
            ColumnDef::new("normal_price", ColumnKind::Number),
        ),
        (
            "priceOverridden",
            ColumnDef::new("price_overridden", ColumnKind::Bool),
        ),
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
    default_order: "id ASC",
};

// The grouped inventory table: one row per fabric family plus one per material
// outside any family, so paging counts families rather than colours. Stock is
// summed per family and location. `search_text` carries the family name and
// every colour's name and SKU, so a search for a colour finds its family;
// the `name` column filters on it but still sorts on the name alone.
const GROUP_SPEC: ListSpec = ListSpec {
    base_sql: r#"
        WITH stock AS (
            SELECT COALESCE(m.family_id, m.id) AS group_id, b.id AS branch_id,
                b.name AS branch_name, b.is_active, b.holds_stock,
                sum(ms.quantity) AS quantity,
                -- A level is per colour, so only a material outside any
                -- family has one to show on its group row.
                max(ms.reorder_level) FILTER (WHERE m.family_id IS NULL) AS reorder_level,
                COALESCE(bool_or(ms.quantity <= ms.reorder_level), false) AS low_stock
            FROM material_stock ms
            JOIN materials m ON m.id = ms.material_id
            JOIN branch b ON b.id = ms.branch_id
            GROUP BY 1, 2, 3, 4, 5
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
                        'lowStock', low_stock,
                        'isActive', is_active,
                        'holdsStock', holds_stock
                    )
                    ORDER BY branch_name
                ) AS locations
            FROM stock
            GROUP BY group_id
        ), low AS (
            -- Colours at or below their reorder level somewhere, per group.
            SELECT COALESCE(m.family_id, m.id) AS group_id,
                count(DISTINCT m.id) AS low_count
            FROM material_stock ms
            JOIN materials m ON m.id = ms.material_id
            WHERE ms.quantity <= ms.reorder_level
            GROUP BY 1
        ), colours AS (
            SELECT family_id,
                count(*) AS colour_count,
                count(*) FILTER (WHERE normal_price IS NOT NULL) AS override_count,
                CASE WHEN count(DISTINCT unit) = 1 THEN min(unit) END AS unit,
                string_agg(concat_ws(' ', name, sku), ' ') AS colour_text
            FROM materials
            WHERE family_id IS NOT NULL
            GROUP BY family_id
        ), groups AS (
            SELECT f.id, 'family' AS kind, f.name, NULL::text AS sku, c.unit,
                f.id AS family_id, f.junior_price, f.normal_price, f.large_price,
                COALESCE(c.colour_count, 0) AS colour_count,
                COALESCE(c.override_count, 0) AS override_count,
                concat_ws(' ', f.name, c.colour_text) AS search_text
            FROM material_families f
            LEFT JOIN colours c ON c.family_id = f.id
            UNION ALL
            SELECT m.id, 'material', m.name, m.sku, m.unit, NULL,
                m.junior_price, m.normal_price, m.large_price, 0, 0,
                concat_ws(' ', m.name, m.sku)
            FROM materials m
            WHERE m.family_id IS NULL
        )
        SELECT g.id, g.kind, g.name, g.sku, g.unit, g.family_id,
            g.junior_price::float8 AS junior_price,
            g.normal_price::float8 AS normal_price,
            g.large_price::float8 AS large_price,
            g.colour_count, g.override_count, g.search_text,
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
            "normalPrice",
            ColumnDef::new("normal_price", ColumnKind::Number),
        ),
        (
            "colourCount",
            ColumnDef::new("colour_count", ColumnKind::Number),
        ),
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
) -> Result<list::Page<MaterialGroup>, AppError> {
    list::fetch_page(state.db(), &GROUP_SPEC, params).await
}

/// Every colour of the given families, through the same base query as the
/// materials list so a colour reads identically in both. One query per page.
pub async fn colours_of(state: &AppState, family_ids: &[Uuid]) -> Result<Vec<Material>, AppError> {
    if family_ids.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!(
        "WITH base AS ({}) SELECT * FROM base WHERE family_id = ANY($1) ORDER BY name, id",
        SPEC.base_sql
    );
    Ok(sqlx::query_as::<_, Material>(&sql)
        .bind(family_ids)
        .fetch_all(state.db())
        .await?)
}

pub async fn list_materials(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<Material>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn get_material(
    state: &AppState,
    material_id: Uuid,
) -> Result<Option<Material>, AppError> {
    list::fetch_by_id(state.db(), &SPEC, material_id).await
}

pub(crate) async fn upsert_stock(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    for entry in entries {
        stock_ledger::attribute(tx, context).await?;
        sqlx::query!(
            r#"
            INSERT INTO material_stock (material_id, branch_id, quantity)
            VALUES ($1, $2, $3::float8)
            ON CONFLICT (material_id, branch_id)
            DO UPDATE SET quantity = material_stock.quantity + EXCLUDED.quantity
            "#,
            material_id,
            entry.location_id,
            entry.quantity,
        )
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

pub async fn create_material(
    state: &AppState,
    name: &str,
    sku: Option<&str>,
    unit: &str,
    family_id: Option<Uuid>,
    prices: Option<&MaterialPrices>,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<Uuid, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    let material_id = insert_material(
        &mut tx, name, sku, unit, family_id, prices, entries, context,
    )
    .await?;
    tx.commit().await?;
    Ok(material_id)
}

/// Inserts one material and its opening stock inside the caller's
/// transaction — shared by `create_material` and by creating a family
/// together with its colours.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn insert_material(
    tx: &mut sqlx::PgTransaction<'_>,
    name: &str,
    sku: Option<&str>,
    unit: &str,
    family_id: Option<Uuid>,
    prices: Option<&MaterialPrices>,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<Uuid, sqlx::Error> {
    let material_id = sqlx::query_scalar!(
        r#"
        INSERT INTO materials (name, sku, unit, family_id, junior_price, normal_price, large_price)
        VALUES ($1, $2, $3, $4, $5::float8, $6::float8, $7::float8)
        RETURNING id
        "#,
        name,
        sku,
        unit,
        family_id,
        prices.map(|p| p.junior_price),
        prices.map(|p| p.normal_price),
        prices.map(|p| p.large_price),
    )
    .fetch_one(&mut **tx)
    .await?;

    upsert_stock(tx, material_id, entries, context).await?;

    Ok(material_id)
}

pub async fn update_material(
    state: &AppState,
    id: Uuid,
    input: &UpdateMaterialInput,
    prices: Option<&MaterialPrices>,
) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query!(
        "UPDATE materials SET name = $2, sku = $3, unit = $4, family_id = $5, junior_price = $6::float8, normal_price = $7::float8, large_price = $8::float8 WHERE id = $1",
        id, input.name, input.sku, input.unit, input.family_id,
        prices.map(|p| p.junior_price), prices.map(|p| p.normal_price), prices.map(|p| p.large_price)
    ).execute(state.db()).await?.rows_affected() > 0)
}

/// Whether a family carries a price of its own: `None` when there is no such
/// family. A colour may only follow a priced family.
pub async fn family_is_priced(
    state: &AppState,
    family_id: Uuid,
) -> Result<Option<bool>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT normal_price IS NOT NULL AS "priced!" FROM material_families WHERE id = $1"#,
        family_id,
    )
    .fetch_optional(state.db())
    .await
}

/// Effective junior/normal/large prices for a set of materials, resolved the
/// same way the list query does (the colour's own price, else its family's).
/// Order pricing reads through this so it can never disagree with what the
/// inventory page shows. A material with neither maps to `None`.
pub async fn effective_prices(
    tx: &mut sqlx::PgTransaction<'_>,
    material_ids: &[Uuid],
) -> Result<std::collections::HashMap<Uuid, Option<(f64, f64, f64)>>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"SELECT m.id,
            COALESCE(m.junior_price, f.junior_price)::float8 AS junior_price,
            COALESCE(m.normal_price, f.normal_price)::float8 AS normal_price,
            COALESCE(m.large_price, f.large_price)::float8 AS large_price
        FROM materials m
        LEFT JOIN material_families f ON f.id = m.family_id
        WHERE m.id = ANY($1)"#,
        material_ids,
    )
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            (
                row.id,
                row.junior_price
                    .zip(row.normal_price)
                    .zip(row.large_price)
                    .map(|((j, n), l)| (j, n, l)),
            )
        })
        .collect())
}

/// Takes the per-material lock every multi-location stock write of one material
/// holds first. Two writes that each touch several of its locations (a receipt
/// at Riffa and Main Store, a move from Main Store to Riffa) would otherwise
/// lock the stock rows in opposite orders and deadlock; holding this lock
/// first makes them queue instead. NO KEY UPDATE still lets invoices take
/// foreign-key share locks on the material row. `None` means no such material.
pub(crate) async fn lock_material(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT id FROM materials WHERE id = $1 FOR NO KEY UPDATE",
        material_id
    )
    .fetch_optional(&mut **tx)
    .await
}

#[derive(Debug, PartialEq, Eq)]
pub enum TransferResult {
    Transferred,
    MissingMaterial,
    InvalidDestination,
    InsufficientStock,
}

pub async fn transfer_stock(
    pool: &sqlx::PgPool,
    material_id: Uuid,
    input: &TransferStockInput,
    actor: &Actor,
) -> Result<TransferResult, sqlx::Error> {
    // Both legs share one transfer id; the trigger names them out/in.
    let context = StockContext::new(Reason::Transfer, actor)
        .transfer(Uuid::new_v4())
        .note(input.note.as_deref());
    let mut tx = pool.begin().await?;
    if lock_material(&mut tx, material_id).await?.is_none() {
        return Ok(TransferResult::MissingMaterial);
    }
    let destination = sqlx::query_scalar!(
        "SELECT id FROM branch WHERE id = $1 AND is_active AND holds_stock FOR SHARE",
        input.to_location_id
    )
    .fetch_optional(&mut *tx)
    .await?;
    if destination.is_none() {
        return Ok(TransferResult::InvalidDestination);
    }
    if !decrement_stock(
        &mut tx,
        material_id,
        input.from_location_id,
        input.quantity,
        &context,
    )
    .await?
    {
        return Ok(TransferResult::InsufficientStock);
    }
    upsert_stock(
        &mut tx,
        material_id,
        &[StockEntryInput {
            location_id: input.to_location_id,
            quantity: input.quantity,
        }],
        &context,
    )
    .await?;
    tx.commit().await?;
    Ok(TransferResult::Transferred)
}

pub async fn add_stock(
    state: &AppState,
    material_id: Uuid,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    let mut tx = state.db().begin().await?;

    lock_material(&mut tx, material_id).await?;
    upsert_stock(&mut tx, material_id, entries, context).await?;

    tx.commit().await?;

    Ok(())
}

// Takes stock off, one guarded statement per location — the same atomic
// check-and-decrement shape as `decrement_stock`, but as a standalone call
// rather than inside an invoice's transaction. Returns the branch ids the
// guard refused (no row there, or not enough of it); the caller reports them
// and the transaction is dropped uncommitted, so a removal is all-or-nothing.
pub async fn remove_stock(
    state: &AppState,
    material_id: Uuid,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let mut tx = state.db().begin().await?;

    lock_material(&mut tx, material_id).await?;
    let mut refused = Vec::new();
    for entry in entries {
        stock_ledger::attribute(&mut tx, context).await?;
        let result = sqlx::query!(
            r#"
            UPDATE material_stock
            SET quantity = quantity - $3::float8
            WHERE material_id = $1
              AND branch_id = $2
              AND quantity >= $3::float8
            "#,
            material_id,
            entry.location_id,
            entry.quantity,
        )
        .execute(&mut *tx)
        .await?;

        if result.rows_affected() == 0 {
            refused.push(entry.location_id);
        }
    }

    if refused.is_empty() {
        tx.commit().await?;
    }

    Ok(refused)
}

// Tx-scoped so invoice creation can consume material inside its own
// transaction, the way products_repository::decrement_stock is shared with
// invoices.
//
// The guard is in the WHERE clause rather than a read-then-write, which makes
// the check and the decrement one atomic, row-locked statement: concurrent
// orders against the last few units of a material can't both succeed.
// `false` means the material has no stock row at that location, or not
// enough of it.
pub async fn decrement_stock(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
    branch_id: Uuid,
    amount: f64,
    context: &StockContext,
) -> Result<bool, sqlx::Error> {
    stock_ledger::attribute(tx, context).await?;
    let result = sqlx::query!(
        r#"
        UPDATE material_stock
        SET quantity = quantity - $3::float8
        WHERE material_id = $1
          AND branch_id = $2
          AND quantity >= $3::float8
        "#,
        material_id,
        branch_id,
        amount,
    )
    .execute(&mut **tx)
    .await?;

    Ok(result.rows_affected() > 0)
}

// Only used to name a material in an out-of-stock message, so it runs on the
// failure path rather than being joined into the consumption itself.
pub async fn material_name(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT name
        FROM materials
        WHERE id = $1
        "#,
        material_id,
    )
    .fetch_optional(&mut **tx)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::PgPool;

    async fn fixture(pool: &PgPool) -> (Uuid, Uuid, Uuid) {
        let material =
            sqlx::query_scalar("INSERT INTO materials(name) VALUES('Cotton') RETURNING id")
                .fetch_one(pool)
                .await
                .unwrap();
        let from = sqlx::query_scalar("INSERT INTO branch(name) VALUES('Source') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
        let to = sqlx::query_scalar("INSERT INTO branch(name) VALUES('Destination') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO material_stock(material_id,branch_id,quantity) VALUES($1,$2,10)")
            .bind(material)
            .bind(from)
            .execute(pool)
            .await
            .unwrap();
        (material, from, to)
    }
    async fn quantity(pool: &PgPool, material: Uuid, location: Uuid) -> f64 {
        sqlx::query_scalar("SELECT COALESCE(SUM(quantity),0)::float8 FROM material_stock WHERE material_id=$1 AND branch_id=$2").bind(material).bind(location).fetch_one(pool).await.unwrap()
    }
    fn movement(from: Uuid, to: Uuid, quantity: f64) -> TransferStockInput {
        TransferStockInput {
            note: None,
            from_location_id: from,
            to_location_id: to,
            quantity,
        }
    }
    #[sqlx::test]
    async fn move_creates_and_then_updates_destination_without_changing_total(pool: PgPool) {
        let (material, from, to) = fixture(&pool).await;
        for amount in [3.25, 6.75] {
            assert_eq!(
                transfer_stock(&pool, material, &movement(from, to, amount), &Actor::NONE)
                    .await
                    .unwrap(),
                TransferResult::Transferred
            );
        }
        assert_eq!(quantity(&pool, material, from).await, 0.0);
        assert_eq!(quantity(&pool, material, to).await, 10.0);
    }
    #[sqlx::test]
    async fn refused_moves_never_debit_source(pool: PgPool) {
        let (material, from, to) = fixture(&pool).await;
        assert_eq!(
            transfer_stock(&pool, material, &movement(from, to, 11.0), &Actor::NONE)
                .await
                .unwrap(),
            TransferResult::InsufficientStock
        );
        for (active, holds) in [(false, true), (true, false)] {
            sqlx::query("UPDATE branch SET is_active=$2, holds_stock=$3 WHERE id=$1")
                .bind(to)
                .bind(active)
                .bind(holds)
                .execute(&pool)
                .await
                .unwrap();
            assert_eq!(
                transfer_stock(&pool, material, &movement(from, to, 1.0), &Actor::NONE)
                    .await
                    .unwrap(),
                TransferResult::InvalidDestination
            );
        }
        assert_eq!(
            transfer_stock(
                &pool,
                Uuid::new_v4(),
                &movement(from, to, 1.0),
                &Actor::NONE
            )
            .await
            .unwrap(),
            TransferResult::MissingMaterial
        );
        assert_eq!(quantity(&pool, material, from).await, 10.0);
        assert_eq!(quantity(&pool, material, to).await, 0.0);
    }
    #[sqlx::test]
    async fn destination_write_failure_rolls_back_source_debit(pool: PgPool) {
        let (material, from, to) = fixture(&pool).await;
        sqlx::query(
            "INSERT INTO material_stock(material_id,branch_id,quantity) VALUES($1,$2,99999999.99)",
        )
        .bind(material)
        .bind(to)
        .execute(&pool)
        .await
        .unwrap();
        assert!(
            transfer_stock(&pool, material, &movement(from, to, 1.0), &Actor::NONE)
                .await
                .is_err()
        );
        assert_eq!(quantity(&pool, material, from).await, 10.0);
        assert_eq!(quantity(&pool, material, to).await, 99_999_999.99);
    }
    #[sqlx::test]
    async fn concurrent_moves_cannot_overdraw_the_source(pool: PgPool) {
        let (material, from, to) = fixture(&pool).await;
        let a = movement(from, to, 8.0);
        let b = a.clone();
        let (a, b) = tokio::join!(
            transfer_stock(&pool, material, &a, &Actor::NONE),
            transfer_stock(&pool, material, &b, &Actor::NONE)
        );
        let results = [a.unwrap(), b.unwrap()];
        assert_eq!(
            results
                .iter()
                .filter(|r| **r == TransferResult::Transferred)
                .count(),
            1
        );
        assert_eq!(
            results
                .iter()
                .filter(|r| **r == TransferResult::InsufficientStock)
                .count(),
            1
        );
        assert_eq!(quantity(&pool, material, from).await, 2.0);
        assert_eq!(quantity(&pool, material, to).await, 8.0);
    }
    #[sqlx::test]
    async fn receipts_and_transfers_queue_instead_of_deadlocking(pool: PgPool) {
        let (material, from, to) = fixture(&pool).await;
        let state = crate::test_support::state(pool.clone(), None, None).await;
        // A receipt touching both locations in the order opposite to the move
        // used to be able to lock the two stock rows against it.
        let receipt = [
            StockEntryInput {
                location_id: to,
                quantity: 1.0,
            },
            StockEntryInput {
                location_id: from,
                quantity: 1.0,
            },
        ];
        let actor = Actor::NONE;
        let context = StockContext::new(Reason::Receipt, &actor);
        let move_one = movement(from, to, 1.0);
        tokio::time::timeout(std::time::Duration::from_secs(20), async {
            for _ in 0..25 {
                let (moved, received) = tokio::join!(
                    transfer_stock(&pool, material, &move_one, &Actor::NONE),
                    add_stock(&state, material, &receipt, &context)
                );
                assert_eq!(moved.unwrap(), TransferResult::Transferred);
                received.unwrap();
            }
        })
        .await
        .unwrap();
        assert_eq!(quantity(&pool, material, from).await, 10.0);
        assert_eq!(quantity(&pool, material, to).await, 50.0);
    }

    #[sqlx::test]
    async fn opposite_moves_serialize_without_deadlock(pool: PgPool) {
        let (material, from, to) = fixture(&pool).await;
        transfer_stock(&pool, material, &movement(from, to, 5.0), &Actor::NONE)
            .await
            .unwrap();
        let a = movement(from, to, 1.0);
        let b = movement(to, from, 1.0);
        let (a, b) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(
                transfer_stock(&pool, material, &a, &Actor::NONE),
                transfer_stock(&pool, material, &b, &Actor::NONE)
            )
        })
        .await
        .unwrap();
        assert_eq!(a.unwrap(), TransferResult::Transferred);
        assert_eq!(b.unwrap(), TransferResult::Transferred);
        assert_eq!(quantity(&pool, material, from).await, 5.0);
        assert_eq!(quantity(&pool, material, to).await, 5.0);
    }
    #[sqlx::test]
    async fn order_pricing_reads_a_colours_own_price_else_its_familys(pool: PgPool) {
        let family: Uuid = sqlx::query_scalar(
            "INSERT INTO material_families(name,junior_price,normal_price,large_price) VALUES('Zabrjad',14,20,22) RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let mut ids = Vec::new();
        for (name, family, own) in [
            ("Zabrjad 1", Some(family), None),
            ("Zabrjad 2", Some(family), Some(30.0)),
            ("Plain", None, Some(9.0)),
            ("Unpriced", None, None),
        ] {
            ids.push(
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO materials(name,family_id,junior_price,normal_price,large_price) VALUES($1,$2,$3,$3,$3) RETURNING id",
                )
                .bind(name)
                .bind(family)
                .bind(own)
                .fetch_one(&pool)
                .await
                .unwrap(),
            );
        }
        let mut tx = pool.begin().await.unwrap();
        let prices = effective_prices(&mut tx, &ids).await.unwrap();
        assert_eq!(prices[&ids[0]], Some((14.0, 20.0, 22.0)));
        assert_eq!(prices[&ids[1]], Some((30.0, 30.0, 30.0)));
        assert_eq!(prices[&ids[2]], Some((9.0, 9.0, 9.0)));
        assert_eq!(prices[&ids[3]], None);

        let state = crate::test_support::state(pool.clone(), None, None).await;
        let listed = get_material(&state, ids[0]).await.unwrap().unwrap();
        assert_eq!(listed.family.as_deref(), Some("Zabrjad"));
        assert_eq!(listed.normal_price, Some(20.0));
        assert!(!listed.price_overridden);
        assert!(
            get_material(&state, ids[1])
                .await
                .unwrap()
                .unwrap()
                .price_overridden
        );
        assert!(
            !get_material(&state, ids[2])
                .await
                .unwrap()
                .unwrap()
                .price_overridden
        );
    }
    #[sqlx::test]
    async fn edit_saves_metadata_and_prices_together_without_affecting_stock(pool: PgPool) {
        let (material, from, _) = fixture(&pool).await;
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let input = UpdateMaterialInput {
            name: "Linen".into(),
            sku: Some("LN".into()),
            unit: "yards".into(),
            family_id: None,
            prices: Default::default(),
        };
        let prices = MaterialPrices {
            junior_price: 10.0,
            normal_price: 20.0,
            large_price: 30.0,
        };
        assert!(update_material(&state, material, &input, Some(&prices))
            .await
            .unwrap());
        let saved = get_material(&state, material).await.unwrap().unwrap();
        assert_eq!(saved.name, "Linen");
        assert_eq!(saved.sku.as_deref(), Some("LN"));
        assert_eq!(saved.family, None);
        assert_eq!(saved.unit, "yards");
        assert_eq!(saved.normal_price, Some(20.0));
        assert_eq!(quantity(&pool, material, from).await, 10.0);
    }
}
