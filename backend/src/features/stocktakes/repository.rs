use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec, Page},
    stock_ledger::{self, Actor, StockContext},
};

use super::types::{ItemKind, SheetRow, Stocktake};

/// Which products a stocktake's sheet lists, given `p` (products), `ps` (its
/// stock row at the stocktake's location) and `l` (its line, if counted):
/// active products, plus retired ones that still hold stock there or were
/// counted. Every material is listed — materials have no retirement. Written
/// once as a macro so the sheet and the progress count can't disagree.
macro_rules! product_on_sheet {
    () => {
        "(p.is_active OR COALESCE(ps.quantity, 0) <> 0 OR l.id IS NOT NULL)"
    };
}

/// The sheet: one row per item per stocktake, scoped to one stocktake by
/// `stocktakeId` (Postgres pushes that predicate into both halves of the
/// `UNION ALL`, so the cross join never materialises other stocktakes).
/// `count_status` and `variance` are computed here so the sheet can filter on
/// them, and so are what confirm will do with each count: `movements_after`
/// (net stock movement of the item at the location since it was counted —
/// live from the ledger while open, as recorded once confirmed) and
/// `expected_quantity` (the count plus that, which confirm sets the stock to); `search_text` lets a search find an item by SKU or family as well.
const SHEET: ListSpec = ListSpec {
    base_sql: concat!(
        r#"
        SELECT
            s.id AS stocktake_id,
            'material' AS item_kind,
            m.id AS item_id,
            m.name,
            m.sku,
            f.name AS family,
            m.unit,
            COALESCE(ms.quantity, 0)::float8 AS system_quantity,
            (ms.id IS NOT NULL) AS stocked,
            l.counted_quantity::float8 AS counted_quantity,
            l.system_quantity::float8 AS system_at_count,
            (l.counted_quantity - l.system_quantity)::float8 AS variance,
            CASE
                WHEN l.id IS NULL THEN 'uncounted'
                WHEN l.counted_quantity = l.system_quantity THEN 'match'
                WHEN l.counted_quantity > l.system_quantity THEN 'over'
                ELSE 'short'
            END AS count_status,
            (l.id IS NOT NULL) AS counted,
            l.counted_at,
            l.counted_by_name,
            CASE WHEN l.id IS NOT NULL
                THEN COALESCE(l.movements_after, mv.moved, 0)::float8
            END AS movements_after,
            COALESCE(COALESCE(l.movements_after, mv.moved, 0) <> 0, false) AS moved_since_count,
            (l.counted_quantity + COALESCE(l.movements_after, mv.moved, 0))::float8 AS expected_quantity,
            l.adjustment::float8 AS adjustment,
            v.version AS line_version,
            COALESCE(f.name, m.name) AS sort_key,
            concat_ws(' ', m.name, m.sku, f.name) AS search_text
        FROM stocktakes s
        CROSS JOIN materials m
        LEFT JOIN material_families f ON f.id = m.family_id
        LEFT JOIN material_stock ms ON ms.material_id = m.id AND ms.branch_id = s.branch_id
        LEFT JOIN stocktake_lines l ON l.stocktake_id = s.id AND l.material_id = m.id
        LEFT JOIN stocktake_item_versions v ON v.stocktake_id = s.id AND v.material_id = m.id
        LEFT JOIN LATERAL (
            SELECT sum(sm.quantity_change) AS moved FROM stock_movements sm
            WHERE l.adjustment IS NULL AND sm.material_id = m.id
                AND sm.branch_id = s.branch_id AND sm.created_at > l.counted_at
        ) mv ON true
        UNION ALL
        SELECT
            s.id,
            'product',
            p.id,
            p.name,
            p.sku,
            NULL,
            NULL,
            COALESCE(ps.quantity, 0)::float8,
            (ps.id IS NOT NULL),
            l.counted_quantity::float8,
            l.system_quantity::float8,
            (l.counted_quantity - l.system_quantity)::float8,
            CASE
                WHEN l.id IS NULL THEN 'uncounted'
                WHEN l.counted_quantity = l.system_quantity THEN 'match'
                WHEN l.counted_quantity > l.system_quantity THEN 'over'
                ELSE 'short'
            END,
            (l.id IS NOT NULL),
            l.counted_at,
            l.counted_by_name,
            CASE WHEN l.id IS NOT NULL
                THEN COALESCE(l.movements_after, mv.moved, 0)::float8
            END,
            COALESCE(COALESCE(l.movements_after, mv.moved, 0) <> 0, false),
            (l.counted_quantity + COALESCE(l.movements_after, mv.moved, 0))::float8,
            l.adjustment::float8,
            v.version,
            p.name,
            concat_ws(' ', p.name, p.sku)
        FROM stocktakes s
        CROSS JOIN products p
        LEFT JOIN product_stock ps ON ps.product_id = p.id AND ps.branch_id = s.branch_id
        LEFT JOIN stocktake_lines l ON l.stocktake_id = s.id AND l.product_id = p.id
        LEFT JOIN stocktake_item_versions v ON v.stocktake_id = s.id AND v.product_id = p.id
        LEFT JOIN LATERAL (
            SELECT sum(sm.quantity_change) AS moved FROM stock_movements sm
            WHERE l.adjustment IS NULL AND sm.product_id = p.id
                AND sm.branch_id = s.branch_id AND sm.created_at > l.counted_at
        ) mv ON true
        WHERE "#,
        product_on_sheet!(),
    ),
    columns: &[
        (
            "stocktakeId",
            ColumnDef::new("stocktake_id", ColumnKind::Uuid),
        ),
        ("itemKind", ColumnDef::new("item_kind", ColumnKind::Text)),
        ("itemId", ColumnDef::new("item_id", ColumnKind::Uuid)),
        (
            "name",
            ColumnDef::new("name", ColumnKind::Text).filtered_on("search_text"),
        ),
        ("sku", ColumnDef::new("sku", ColumnKind::Text)),
        ("family", ColumnDef::new("family", ColumnKind::Text)),
        (
            "systemQuantity",
            ColumnDef::new("system_quantity", ColumnKind::Number),
        ),
        (
            "countedQuantity",
            ColumnDef::new("counted_quantity", ColumnKind::Number),
        ),
        ("variance", ColumnDef::new("variance", ColumnKind::Number)),
        ("counted", ColumnDef::new("counted", ColumnKind::Bool)),
        (
            "countStatus",
            ColumnDef::new("count_status", ColumnKind::Text),
        ),
        (
            "countedByName",
            ColumnDef::new("counted_by_name", ColumnKind::Text),
        ),
        (
            "movementsAfter",
            ColumnDef::new("movements_after", ColumnKind::Number),
        ),
        (
            "movedSinceCount",
            ColumnDef::new("moved_since_count", ColumnKind::Bool),
        ),
        (
            "expectedQuantity",
            ColumnDef::new("expected_quantity", ColumnKind::Number),
        ),
    ],
    // Materials grouped by family (an ungrouped material sorts by its own
    // name), then products; the item id makes the order total.
    default_order: "item_kind, sort_key, name, item_id",
};

/// The stocktakes page. Progress is computed per row: for an open stocktake
/// `sheet_items` follows the catalog as it changes; a confirmed one reports
/// what its sheet held at confirm.
const STOCKTAKES: ListSpec = ListSpec {
    base_sql: concat!(
        r#"
        SELECT
            s.id,
            s.branch_id AS location_id,
            b.name AS location,
            s.status,
            s.note,
            s.started_at,
            s.started_at::date AS started_on,
            s.started_by_id,
            s.started_by_name,
            s.closed_at,
            s.closed_by_id,
            s.closed_by_name,
            COALESCE(
                s.sheet_items,
                (SELECT count(*) FROM materials)
                + (SELECT count(*) FROM products p
                    LEFT JOIN product_stock ps ON ps.product_id = p.id AND ps.branch_id = s.branch_id
                    LEFT JOIN stocktake_lines l ON l.stocktake_id = s.id AND l.product_id = p.id
                    WHERE "#,
        product_on_sheet!(),
        r#")
            )::int8 AS sheet_items,
            (SELECT count(*) FROM stocktake_lines l WHERE l.stocktake_id = s.id) AS counted_items,
            (SELECT count(*) FROM stocktake_lines l
                WHERE l.stocktake_id = s.id AND l.counted_quantity <> l.system_quantity) AS variance_items,
            s.adjusted_lines
        FROM stocktakes s
        JOIN branch b ON b.id = s.branch_id
        "#,
    ),
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        (
            "locationId",
            ColumnDef::new("location_id", ColumnKind::Uuid),
        ),
        ("location", ColumnDef::new("location", ColumnKind::Text)),
        ("status", ColumnDef::new("status", ColumnKind::Text)),
        ("startedAt", ColumnDef::new("started_on", ColumnKind::Date)),
        (
            "startedByName",
            ColumnDef::new("started_by_name", ColumnKind::Text),
        ),
        (
            "countedItems",
            ColumnDef::new("counted_items", ColumnKind::Number),
        ),
    ],
    default_order: "started_at DESC, id DESC",
};

pub async fn list_stocktakes(
    db: &sqlx::PgPool,
    params: &ListParams,
) -> Result<Page<Stocktake>, AppError> {
    list::fetch_page(db, &STOCKTAKES, params).await
}

pub async fn get_stocktake<'e>(
    db: impl sqlx::PgExecutor<'e>,
    id: Uuid,
) -> Result<Option<Stocktake>, AppError> {
    list::fetch_by_id(db, &STOCKTAKES, id).await
}

pub async fn list_sheet(
    db: &sqlx::PgPool,
    params: &ListParams,
) -> Result<Page<SheetRow>, AppError> {
    list::fetch_page(db, &SHEET, params).await
}

/// `list_sheet` inside the caller's transaction.
pub async fn list_sheet_in(
    tx: &mut sqlx::PgTransaction<'_>,
    params: &ListParams,
) -> Result<Page<SheetRow>, AppError> {
    list::fetch_page_on(&mut **tx, &SHEET, params).await
}

/// An active location that holds stock, share-locked so it can't be retired
/// or lose the capability while the caller works on it.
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

pub async fn open_stocktake_at(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT id FROM stocktakes WHERE branch_id = $1 AND status = 'open'",
        location_id
    )
    .fetch_optional(&mut **tx)
    .await
}

pub async fn insert_stocktake(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
    note: Option<&str>,
    actor: &Actor,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        INSERT INTO stocktakes (branch_id, note, started_by_id, started_by_name)
        VALUES ($1, $2, $3, $4)
        RETURNING id
        "#,
        location_id,
        note,
        actor.id.as_deref(),
        actor.name.as_deref(),
    )
    .fetch_one(&mut **tx)
    .await
}

pub struct LockedStocktake {
    pub location_id: Uuid,
    pub status: String,
}

/// Locks a stocktake row: shared while saving a count, so several people can
/// count at once, and exclusive while confirming or abandoning it, which
/// waits for counts in flight and keeps new ones out until it commits.
pub async fn lock_stocktake(
    tx: &mut sqlx::PgTransaction<'_>,
    id: Uuid,
    exclusive: bool,
) -> Result<Option<LockedStocktake>, sqlx::Error> {
    let row = if exclusive {
        sqlx::query!(
            "SELECT branch_id, status FROM stocktakes WHERE id = $1 FOR UPDATE",
            id
        )
        .fetch_optional(&mut **tx)
        .await?
        .map(|row| LockedStocktake {
            location_id: row.branch_id,
            status: row.status,
        })
    } else {
        sqlx::query!(
            "SELECT branch_id, status FROM stocktakes WHERE id = $1 FOR SHARE",
            id
        )
        .fetch_optional(&mut **tx)
        .await?
        .map(|row| LockedStocktake {
            location_id: row.branch_id,
            status: row.status,
        })
    };
    Ok(row)
}

/// Saves (or replaces) one item's count, serialised with every stock write to
/// the same item at the location, so each movement is unambiguously before
/// `counted_at` (and already in `system_quantity`) or after it (and added at
/// confirm):
///
/// - With a stock row, the row is share-locked: a write in flight commits
///   before the count is stamped, and a later one waits for the count.
/// - Without one there is no row to lock, so the item itself is locked
///   `FOR UPDATE`. A first receipt creating the row needs `FOR KEY SHARE` on
///   the item for its foreign key, which conflicts: one in flight commits
///   first, and a later one waits for the count.
///
/// The stock row is locked before the item, the order other stock writers
/// take them in, so the two can't deadlock. `system_quantity` is read in the
/// next statement, whose snapshot includes whatever committed meanwhile.
///
/// The caller holds `lock_item` for the pair.
pub async fn upsert_line(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    location_id: Uuid,
    kind: ItemKind,
    item_id: Uuid,
    counted_quantity: f64,
    actor: &Actor,
) -> Result<(), sqlx::Error> {
    match kind {
        ItemKind::Material => {
            let stocked = sqlx::query!(
                "SELECT id FROM material_stock WHERE material_id = $1 AND branch_id = $2 FOR SHARE",
                item_id,
                location_id,
            )
            .fetch_optional(&mut **tx)
            .await?
            .is_some();
            if !stocked {
                sqlx::query!("SELECT id FROM materials WHERE id = $1 FOR UPDATE", item_id)
                    .fetch_optional(&mut **tx)
                    .await?;
            }
            sqlx::query!(
                r#"
                INSERT INTO stocktake_lines (
                    stocktake_id, material_id, counted_quantity, system_quantity,
                    counted_by_id, counted_by_name
                )
                VALUES (
                    $1, $2, $3::float8,
                    COALESCE((SELECT quantity FROM material_stock WHERE material_id = $2 AND branch_id = $4), 0),
                    $5, $6
                )
                ON CONFLICT (stocktake_id, material_id) DO UPDATE SET
                    counted_quantity = EXCLUDED.counted_quantity,
                    system_quantity = EXCLUDED.system_quantity,
                    counted_at = clock_timestamp(),
                    counted_by_id = EXCLUDED.counted_by_id,
                    counted_by_name = EXCLUDED.counted_by_name
                "#,
                stocktake_id,
                item_id,
                counted_quantity,
                location_id,
                actor.id.as_deref(),
                actor.name.as_deref(),
            )
            .execute(&mut **tx)
            .await?;
        }
        ItemKind::Product => {
            let stocked = sqlx::query!(
                "SELECT id FROM product_stock WHERE product_id = $1 AND branch_id = $2 FOR SHARE",
                item_id,
                location_id,
            )
            .fetch_optional(&mut **tx)
            .await?
            .is_some();
            if !stocked {
                sqlx::query!("SELECT id FROM products WHERE id = $1 FOR UPDATE", item_id)
                    .fetch_optional(&mut **tx)
                    .await?;
            }
            sqlx::query!(
                r#"
                INSERT INTO stocktake_lines (
                    stocktake_id, product_id, counted_quantity, system_quantity,
                    counted_by_id, counted_by_name
                )
                VALUES (
                    $1, $2, $3::float8,
                    COALESCE((SELECT quantity FROM product_stock WHERE product_id = $2 AND branch_id = $4), 0),
                    $5, $6
                )
                ON CONFLICT (stocktake_id, product_id) DO UPDATE SET
                    counted_quantity = EXCLUDED.counted_quantity,
                    system_quantity = EXCLUDED.system_quantity,
                    counted_at = clock_timestamp(),
                    counted_by_id = EXCLUDED.counted_by_id,
                    counted_by_name = EXCLUDED.counted_by_name
                "#,
                stocktake_id,
                item_id,
                counted_quantity,
                location_id,
                actor.id.as_deref(),
                actor.name.as_deref(),
            )
            .execute(&mut **tx)
            .await?;
        }
    }
    Ok(())
}

/// Serialises every save and clear of one item on one stocktake, for the
/// rest of the transaction, with a transaction-scoped advisory lock on the
/// pair. Without it, a first receipt committing between two counters'
/// lookups could send one down `upsert_line`'s stock-row branch and the other
/// down its item branch, and their inserts could deadlock on the unique key
/// and the item lock; and the versions `bump_version` hands out would not
/// follow commit order.
pub async fn lock_item(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    item_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || ':' || $2::uuid::text, 0))",
        stocktake_id,
        item_id,
    )
    .fetch_one(&mut **tx)
    .await?;
    Ok(())
}

/// Records that an item's count changed (saved or cleared) and returns its
/// new version. Call under `lock_item`, after the change.
pub async fn bump_version(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    kind: ItemKind,
    item_id: Uuid,
) -> Result<i64, sqlx::Error> {
    match kind {
        ItemKind::Material => {
            sqlx::query_scalar!(
                r#"
                INSERT INTO stocktake_item_versions (stocktake_id, material_id, version)
                VALUES ($1, $2, nextval('stocktake_item_version_seq'))
                ON CONFLICT (stocktake_id, material_id)
                    DO UPDATE SET version = nextval('stocktake_item_version_seq')
                RETURNING version
                "#,
                stocktake_id,
                item_id,
            )
            .fetch_one(&mut **tx)
            .await
        }
        ItemKind::Product => {
            sqlx::query_scalar!(
                r#"
                INSERT INTO stocktake_item_versions (stocktake_id, product_id, version)
                VALUES ($1, $2, nextval('stocktake_item_version_seq'))
                ON CONFLICT (stocktake_id, product_id)
                    DO UPDATE SET version = nextval('stocktake_item_version_seq')
                RETURNING version
                "#,
                stocktake_id,
                item_id,
            )
            .fetch_one(&mut **tx)
            .await
        }
    }
}

pub async fn delete_line(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    kind: ItemKind,
    item_id: Uuid,
) -> Result<bool, sqlx::Error> {
    let result = match kind {
        ItemKind::Material => {
            sqlx::query!(
                "DELETE FROM stocktake_lines WHERE stocktake_id = $1 AND material_id = $2",
                stocktake_id,
                item_id,
            )
            .execute(&mut **tx)
            .await?
        }
        ItemKind::Product => {
            sqlx::query!(
                "DELETE FROM stocktake_lines WHERE stocktake_id = $1 AND product_id = $2",
                stocktake_id,
                item_id,
            )
            .execute(&mut **tx)
            .await?
        }
    };
    Ok(result.rows_affected() > 0)
}

/// Creates an empty (zero) stock row for each counted item that has none and
/// was counted above zero, so that confirm can lock a row for every item it
/// may write. A zero insert changes no quantity, so the ledger records
/// nothing. `ON CONFLICT DO NOTHING` waits out a concurrent insert of the
/// same row rather than racing it.
pub async fn ensure_stock_rows(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    location_id: Uuid,
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        INSERT INTO material_stock (material_id, branch_id, quantity)
        SELECT l.material_id, $2, 0 FROM stocktake_lines l
        WHERE l.stocktake_id = $1 AND l.material_id IS NOT NULL AND l.counted_quantity <> 0
        ORDER BY l.material_id
        ON CONFLICT (material_id, branch_id) DO NOTHING
        "#,
        stocktake_id,
        location_id,
    )
    .execute(&mut **tx)
    .await?;
    stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        INSERT INTO product_stock (product_id, branch_id, quantity)
        SELECT l.product_id, $2, 0 FROM stocktake_lines l
        WHERE l.stocktake_id = $1 AND l.product_id IS NOT NULL AND l.counted_quantity <> 0
        ORDER BY l.product_id
        ON CONFLICT (product_id, branch_id) DO NOTHING
        "#,
        stocktake_id,
        location_id,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Locks every counted item's stock row at the location, materials then
/// products, each by item id: a fixed order, so two writers working through
/// the same rows can't deadlock. The sort sits below the lock in the plan,
/// so rows are locked in the order they are sorted.
pub async fn lock_counted_stock(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    location_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        SELECT ms.id FROM material_stock ms
        JOIN stocktake_lines l ON l.material_id = ms.material_id AND l.stocktake_id = $1
        WHERE ms.branch_id = $2
        ORDER BY ms.material_id
        FOR UPDATE OF ms
        "#,
        stocktake_id,
        location_id,
    )
    .fetch_all(&mut **tx)
    .await?;
    sqlx::query!(
        r#"
        SELECT ps.id FROM product_stock ps
        JOIN stocktake_lines l ON l.product_id = ps.product_id AND l.stocktake_id = $1
        WHERE ps.branch_id = $2
        ORDER BY ps.product_id
        FOR UPDATE OF ps
        "#,
        stocktake_id,
        location_id,
    )
    .fetch_all(&mut **tx)
    .await?;
    Ok(())
}

/// One counted line, resolved against the ledger: `target` is the count plus
/// every movement of the item at the location after it was counted, and
/// `change` how far that is from the live quantity. Computed in NUMERIC, so
/// there is no float drift in the comparison.
#[derive(Debug)]
pub struct LineTarget {
    pub line_id: Uuid,
    pub kind: ItemKind,
    pub item_id: Uuid,
    /// The item's name, for telling staff which items to recount.
    pub name: String,
    pub movements_after: f64,
    pub target: f64,
    pub change: f64,
}

/// Every counted line's target, in the same fixed order as the locks. Call
/// after `lock_counted_stock`: with the rows locked no new movement can land
/// on them, so the sums are final for this transaction. The CTE is
/// `MATERIALIZED` because `movements_after` is used three times below; inlined,
/// Postgres would run each line's ledger sums three times over.
pub async fn line_targets(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    location_id: Uuid,
) -> Result<Vec<LineTarget>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"
        WITH resolved AS MATERIALIZED (
            SELECT
                l.id,
                l.material_id,
                l.product_id,
                l.counted_quantity,
                COALESCE(m.name, p.name) AS name,
                COALESCE(ms.quantity, ps.quantity, 0) AS live,
                COALESCE((
                    SELECT sum(sm.quantity_change) FROM stock_movements sm
                    WHERE l.material_id IS NOT NULL AND sm.material_id = l.material_id
                        AND sm.branch_id = $2 AND sm.created_at > l.counted_at
                ), (
                    SELECT sum(sm.quantity_change) FROM stock_movements sm
                    WHERE l.product_id IS NOT NULL AND sm.product_id = l.product_id
                        AND sm.branch_id = $2 AND sm.created_at > l.counted_at
                ), 0) AS movements_after
            FROM stocktake_lines l
            LEFT JOIN materials m ON m.id = l.material_id
            LEFT JOIN products p ON p.id = l.product_id
            LEFT JOIN material_stock ms ON ms.material_id = l.material_id AND ms.branch_id = $2
            LEFT JOIN product_stock ps ON ps.product_id = l.product_id AND ps.branch_id = $2
            WHERE l.stocktake_id = $1
        )
        SELECT
            id AS "line_id!",
            material_id,
            product_id,
            name AS "name!",
            movements_after::float8 AS "movements_after!",
            (counted_quantity + movements_after)::float8 AS "target!",
            (counted_quantity + movements_after - live)::float8 AS "change!"
        FROM resolved
        ORDER BY material_id IS NULL, material_id, product_id
        "#,
        stocktake_id,
        location_id,
    )
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let (kind, item_id) = match (row.material_id, row.product_id) {
                (Some(id), _) => (ItemKind::Material, id),
                (None, Some(id)) => (ItemKind::Product, id),
                (None, None) => unreachable!("a line has exactly one item"),
            };
            LineTarget {
                line_id: row.line_id,
                kind,
                item_id,
                name: row.name,
                movements_after: row.movements_after,
                target: row.target,
                change: row.change,
            }
        })
        .collect())
}

/// Sets each item's quantity at the location to its target, in item order.
/// The ledger trigger records each change as a `stocktake` movement through
/// `context`.
pub async fn set_material_quantities(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
    ids: &[Uuid],
    quantities: &[f64],
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        INSERT INTO material_stock (material_id, branch_id, quantity)
        SELECT t.id, $1, t.quantity::numeric
        FROM unnest($2::uuid[], $3::float8[]) AS t(id, quantity)
        ORDER BY t.id
        ON CONFLICT (material_id, branch_id) DO UPDATE SET quantity = EXCLUDED.quantity
        "#,
        location_id,
        ids,
        quantities,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn set_product_quantities(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
    ids: &[Uuid],
    quantities: &[f64],
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        INSERT INTO product_stock (product_id, branch_id, quantity)
        SELECT t.id, $1, t.quantity::numeric
        FROM unnest($2::uuid[], $3::float8[]) AS t(id, quantity)
        ORDER BY t.id
        ON CONFLICT (product_id, branch_id) DO UPDATE SET quantity = EXCLUDED.quantity
        "#,
        location_id,
        ids,
        quantities,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Records on each line what confirm found and did.
pub async fn record_line_results(
    tx: &mut sqlx::PgTransaction<'_>,
    line_ids: &[Uuid],
    movements_after: &[f64],
    adjustments: &[f64],
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE stocktake_lines l
        SET movements_after = t.movements_after::numeric, adjustment = t.adjustment::numeric
        FROM unnest($1::uuid[], $2::float8[], $3::float8[]) AS t(id, movements_after, adjustment)
        WHERE l.id = t.id
        "#,
        line_ids,
        movements_after,
        adjustments,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn mark_confirmed(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    note: Option<&str>,
    actor: &Actor,
    sheet_items: i32,
    counted_lines: i32,
    adjusted_lines: i32,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE stocktakes SET
            status = 'confirmed', note = COALESCE($2, note),
            closed_at = clock_timestamp(), closed_by_id = $3, closed_by_name = $4,
            sheet_items = $5, counted_lines = $6, adjusted_lines = $7
        WHERE id = $1
        "#,
        stocktake_id,
        note,
        actor.id.as_deref(),
        actor.name.as_deref(),
        sheet_items,
        counted_lines,
        adjusted_lines,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Closes a draft without touching stock, freezing its sheet size so its
/// progress no longer follows the catalog.
pub async fn mark_abandoned(
    tx: &mut sqlx::PgTransaction<'_>,
    stocktake_id: Uuid,
    note: Option<&str>,
    actor: &Actor,
    sheet_items: i32,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE stocktakes SET
            status = 'abandoned', note = COALESCE($2, note),
            closed_at = clock_timestamp(), closed_by_id = $3, closed_by_name = $4,
            sheet_items = $5
        WHERE id = $1
        "#,
        stocktake_id,
        note,
        actor.id.as_deref(),
        actor.name.as_deref(),
        sheet_items,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}
