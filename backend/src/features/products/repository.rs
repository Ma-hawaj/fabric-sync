use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
    stock_ledger::{self, Actor, Reason, StockContext},
};

use super::types::{Product, StockEntryInput, TransferStockInput};

// Returns inactive products too — the products page lists them behind a status
// filter, and the invoice form narrows to the active ones itself. `status` is
// the token that filter sends.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            p.id,
            p.name,
            p.sku,
            p.unit_price::float8 AS unit_price,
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
        LEFT JOIN product_stock ps ON ps.product_id = p.id
        LEFT JOIN branch b ON b.id = ps.branch_id
        GROUP BY p.id, p.name, p.sku, p.unit_price, p.is_active
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("name", ColumnDef::new("name", ColumnKind::Text)),
        ("sku", ColumnDef::new("sku", ColumnKind::Text)),
        (
            "unitPrice",
            ColumnDef::new("unit_price", ColumnKind::Number),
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

pub async fn create_product(
    state: &AppState,
    name: &str,
    sku: Option<&str>,
    unit_price: f64,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<Uuid, sqlx::Error> {
    let mut tx = state.db().begin().await?;

    let product_id = sqlx::query_scalar!(
        r#"
        INSERT INTO products (name, sku, unit_price)
        VALUES ($1, $2, $3::float8)
        RETURNING id
        "#,
        name,
        sku,
        unit_price,
    )
    .fetch_one(&mut *tx)
    .await?;

    upsert_stock(&mut tx, product_id, entries, context).await?;

    tx.commit().await?;

    Ok(product_id)
}

// COALESCE leaves any field the caller omitted untouched, so a partial update
// (e.g. just `is_active`) stays a single statement. `sku` needs the extra arm
// because it is the one nullable column: an omitted sku is `NULL` and must
// keep the stored value, while an explicit empty string means "clear it".
pub async fn update_product(
    state: &AppState,
    product_id: Uuid,
    name: Option<&str>,
    sku: Option<&str>,
    unit_price: Option<f64>,
    is_active: Option<bool>,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        UPDATE products
        SET name = COALESCE($2, name),
            sku = CASE
                WHEN $3::text IS NULL THEN sku
                WHEN $3 = '' THEN NULL
                ELSE $3
            END,
            unit_price = COALESCE($4::float8, unit_price),
            is_active = COALESCE($5, is_active)
        WHERE id = $1
        RETURNING id
        "#,
        product_id,
        name,
        sku,
        unit_price,
        is_active,
    )
    .fetch_optional(state.db())
    .await
}

pub async fn add_stock(
    state: &AppState,
    product_id: Uuid,
    entries: &[StockEntryInput],
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    let mut tx = state.db().begin().await?;

    lock_product(&mut tx, product_id).await?;
    upsert_stock(&mut tx, product_id, entries, context).await?;

    tx.commit().await?;

    Ok(())
}

/// Takes the per-product lock every multi-location stock write of one product
/// holds first. Two writes that each touch several of its locations (a receipt
/// at Riffa and Main Store, a move from Main Store to Riffa) would otherwise
/// lock the stock rows in opposite orders and deadlock; holding this lock
/// first makes them queue instead. NO KEY UPDATE still lets invoices take
/// foreign-key share locks on the product row. `None` means no such product.
async fn lock_product(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT id FROM products WHERE id = $1 FOR NO KEY UPDATE",
        product_id
    )
    .fetch_optional(&mut **tx)
    .await
}

#[derive(Debug, PartialEq, Eq)]
pub enum TransferResult {
    Transferred,
    MissingProduct,
    InvalidDestination,
    InsufficientStock,
}

/// Moves stock between two locations in one transaction, so the product's
/// total never changes. The same shape as `materials::repository::transfer_stock`.
pub async fn transfer_stock(
    pool: &sqlx::PgPool,
    product_id: Uuid,
    input: &TransferStockInput,
    actor: &Actor,
) -> Result<TransferResult, sqlx::Error> {
    // Both legs share one transfer id; the trigger names them out/in.
    let context = StockContext::new(Reason::Transfer, actor)
        .transfer(Uuid::new_v4())
        .note(input.note.as_deref());
    let mut tx = pool.begin().await?;
    if lock_product(&mut tx, product_id).await?.is_none() {
        return Ok(TransferResult::MissingProduct);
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
    if decrement_stock(
        &mut tx,
        product_id,
        input.from_location_id,
        input.quantity,
        &context,
    )
    .await?
    .is_none()
    {
        return Ok(TransferResult::InsufficientStock);
    }
    upsert_stock(
        &mut tx,
        product_id,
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

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::PgPool;

    async fn fixture(pool: &PgPool) -> (Uuid, Uuid, Uuid) {
        let product =
            sqlx::query_scalar("INSERT INTO products(name) VALUES('Cufflinks') RETURNING id")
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
        sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,10)")
            .bind(product)
            .bind(from)
            .execute(pool)
            .await
            .unwrap();
        (product, from, to)
    }

    async fn quantity(pool: &PgPool, product: Uuid, location: Uuid) -> f64 {
        sqlx::query_scalar("SELECT COALESCE(SUM(quantity),0)::float8 FROM product_stock WHERE product_id=$1 AND branch_id=$2")
            .bind(product)
            .bind(location)
            .fetch_one(pool)
            .await
            .unwrap()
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
        let (product, from, to) = fixture(&pool).await;
        for amount in [4.0, 6.0] {
            assert_eq!(
                transfer_stock(&pool, product, &movement(from, to, amount), &Actor::NONE)
                    .await
                    .unwrap(),
                TransferResult::Transferred
            );
        }
        assert_eq!(quantity(&pool, product, from).await, 0.0);
        assert_eq!(quantity(&pool, product, to).await, 10.0);
    }

    #[sqlx::test]
    async fn both_legs_are_recorded_as_one_transfer(pool: PgPool) {
        let (product, from, to) = fixture(&pool).await;
        let mut input = movement(from, to, 3.0);
        input.note = Some("Restock the shop".into());
        transfer_stock(&pool, product, &input, &Actor::NONE)
            .await
            .unwrap();
        let rows: Vec<(String, f64, Uuid, Option<Uuid>, Option<String>)> = sqlx::query_as(
            "SELECT reason, quantity_change::float8, branch_id, transfer_id, note
             FROM stock_movements WHERE product_id = $1 AND reason LIKE 'transfer%'
             ORDER BY reason",
        )
        .bind(product)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            (rows[0].0.as_str(), rows[0].1, rows[0].2),
            ("transfer_in", 3.0, to)
        );
        assert_eq!(
            (rows[1].0.as_str(), rows[1].1, rows[1].2),
            ("transfer_out", -3.0, from)
        );
        assert!(rows[0].3.is_some());
        assert_eq!(rows[0].3, rows[1].3);
        assert!(rows
            .iter()
            .all(|row| row.4.as_deref() == Some("Restock the shop")));
    }

    #[sqlx::test]
    async fn refused_moves_never_debit_source(pool: PgPool) {
        let (product, from, to) = fixture(&pool).await;
        assert_eq!(
            transfer_stock(&pool, product, &movement(from, to, 11.0), &Actor::NONE)
                .await
                .unwrap(),
            TransferResult::InsufficientStock
        );
        // A location the product has never been stocked at has nothing to give.
        assert_eq!(
            transfer_stock(&pool, product, &movement(to, from, 1.0), &Actor::NONE)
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
                transfer_stock(&pool, product, &movement(from, to, 1.0), &Actor::NONE)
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
            TransferResult::MissingProduct
        );
        assert_eq!(quantity(&pool, product, from).await, 10.0);
        assert_eq!(quantity(&pool, product, to).await, 0.0);
    }

    #[sqlx::test]
    async fn destination_write_failure_rolls_back_source_debit(pool: PgPool) {
        let (product, from, to) = fixture(&pool).await;
        sqlx::query(
            "INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,99999999.99)",
        )
        .bind(product)
        .bind(to)
        .execute(&pool)
        .await
        .unwrap();
        assert!(
            transfer_stock(&pool, product, &movement(from, to, 1.0), &Actor::NONE)
                .await
                .is_err()
        );
        assert_eq!(quantity(&pool, product, from).await, 10.0);
        assert_eq!(quantity(&pool, product, to).await, 99_999_999.99);
    }

    #[sqlx::test]
    async fn concurrent_moves_cannot_overdraw_the_source(pool: PgPool) {
        let (product, from, to) = fixture(&pool).await;
        let a = movement(from, to, 8.0);
        let b = a.clone();
        let (a, b) = tokio::join!(
            transfer_stock(&pool, product, &a, &Actor::NONE),
            transfer_stock(&pool, product, &b, &Actor::NONE)
        );
        let mut results = [a.unwrap(), b.unwrap()];
        results.sort_by_key(|result| result == &TransferResult::InsufficientStock);
        assert_eq!(
            results,
            [
                TransferResult::Transferred,
                TransferResult::InsufficientStock
            ]
        );
        assert_eq!(quantity(&pool, product, from).await, 2.0);
        assert_eq!(quantity(&pool, product, to).await, 8.0);
    }

    #[sqlx::test]
    async fn receipts_and_transfers_queue_instead_of_deadlocking(pool: PgPool) {
        let (product, from, to) = fixture(&pool).await;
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
                    transfer_stock(&pool, product, &move_one, &Actor::NONE),
                    add_stock(&state, product, &receipt, &context)
                );
                assert_eq!(moved.unwrap(), TransferResult::Transferred);
                received.unwrap();
            }
        })
        .await
        .unwrap();
        assert_eq!(quantity(&pool, product, from).await, 10.0);
        assert_eq!(quantity(&pool, product, to).await, 50.0);
    }

    #[sqlx::test]
    async fn opposite_moves_serialize_without_deadlock(pool: PgPool) {
        let (product, from, to) = fixture(&pool).await;
        transfer_stock(&pool, product, &movement(from, to, 5.0), &Actor::NONE)
            .await
            .unwrap();
        let a = movement(from, to, 1.0);
        let b = movement(to, from, 1.0);
        let (a, b) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(
                transfer_stock(&pool, product, &a, &Actor::NONE),
                transfer_stock(&pool, product, &b, &Actor::NONE)
            )
        })
        .await
        .unwrap();
        assert_eq!(a.unwrap(), TransferResult::Transferred);
        assert_eq!(b.unwrap(), TransferResult::Transferred);
        assert_eq!(quantity(&pool, product, from).await, 5.0);
        assert_eq!(quantity(&pool, product, to).await, 5.0);
    }
}
