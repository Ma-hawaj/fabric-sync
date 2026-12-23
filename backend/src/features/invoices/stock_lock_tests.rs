//! A sale can take one item from several locations (each product line, and
//! each fabric line, names its own). It must not deadlock against a transfer
//! between the same locations, which locks the item and then both stock rows.
use super::service;
use crate::{
    features::{
        materials::{repository as materials, types::TransferStockInput as MaterialTransfer},
        products::{repository as products, types::TransferStockInput as ProductTransfer},
    },
    stock_ledger::Actor,
    test_support,
};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

struct Shop {
    product: Uuid,
    material: Uuid,
    first: Uuid,
    second: Uuid,
}

async fn shop(pool: &PgPool) -> Shop {
    let (_, _, first, _) = test_support::invoice(pool, 0, false).await;
    let second: Uuid = sqlx::query_scalar("INSERT INTO branch(name) VALUES('Second') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    let product: Uuid =
        sqlx::query_scalar("INSERT INTO products(name,unit_price) VALUES('Shirt',20) RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let material: Uuid = sqlx::query_scalar(
        "INSERT INTO materials(name,junior_price,normal_price,large_price) VALUES('Cotton',1,2,3) RETURNING id",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    for branch in [first, second] {
        sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,1000)")
            .bind(product)
            .bind(branch)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO material_stock(material_id,branch_id,quantity) VALUES($1,$2,1000)",
        )
        .bind(material)
        .bind(branch)
        .execute(pool)
        .await
        .unwrap();
    }
    Shop {
        product,
        material,
        first,
        second,
    }
}

/// One sale taking the product and the fabric from both locations, first
/// location first: the order a transfer the other way locks them against.
fn sale(shop: &Shop) -> Value {
    let product = |branch| json!({"productId": shop.product, "branchId": branch, "quantity": 1, "unitPrice": 20});
    let material = |branch| json!({"materialId": shop.material, "branchId": branch, "quantity": 1, "unitPrice": 2});
    json!({
        "expectedVatRate": 0.1, "discountUnit": "amount", "issuingBranchId": shop.first,
        "branchId": shop.first, "collectionMethod": "pickup",
        "products": [product(shop.first), product(shop.second)],
        "materials": [material(shop.first), material(shop.second)],
    })
}

async fn quantities(pool: &PgPool, shop: &Shop) -> (f64, f64) {
    let product: f64 =
        sqlx::query_scalar("SELECT SUM(quantity)::float8 FROM product_stock WHERE product_id = $1")
            .bind(shop.product)
            .fetch_one(pool)
            .await
            .unwrap();
    let material: f64 = sqlx::query_scalar(
        "SELECT SUM(quantity)::float8 FROM material_stock WHERE material_id = $1",
    )
    .bind(shop.material)
    .fetch_one(pool)
    .await
    .unwrap();
    (product, material)
}

#[sqlx::test]
async fn sales_from_two_locations_queue_behind_transfers_between_them(pool: PgPool) {
    let shop = shop(&pool).await;
    let state = test_support::state(pool.clone(), None, None).await;
    let product_move = ProductTransfer {
        from_location_id: shop.second,
        to_location_id: shop.first,
        quantity: 1.0,
        note: None,
    };
    let material_move = MaterialTransfer {
        from_location_id: shop.second,
        to_location_id: shop.first,
        quantity: 1.0,
        note: None,
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        for _ in 0..15 {
            let (sold, product_moved, material_moved) = tokio::join!(
                service::create_invoice(
                    &state,
                    serde_json::from_value(sale(&shop)).unwrap(),
                    "staff"
                ),
                products::transfer_stock(&pool, shop.product, &product_move, &Actor::NONE),
                materials::transfer_stock(&pool, shop.material, &material_move, &Actor::NONE)
            );
            sold.unwrap();
            assert_eq!(
                product_moved.unwrap(),
                products::TransferResult::Transferred
            );
            assert_eq!(
                material_moved.unwrap(),
                materials::TransferResult::Transferred
            );
        }
    })
    .await
    .unwrap();
    // Each sale took two of each; transfers kept the totals.
    assert_eq!(
        quantities(&pool, &shop).await,
        (2000.0 - 30.0, 2000.0 - 30.0)
    );
}

#[sqlx::test]
async fn invoice_edits_queue_behind_transfers_too(pool: PgPool) {
    let shop = shop(&pool).await;
    let state = test_support::state(pool.clone(), None, None).await;
    let created = service::create_invoice(
        &state,
        serde_json::from_value(sale(&shop)).unwrap(),
        "staff",
    )
    .await
    .unwrap();
    let product_move = ProductTransfer {
        from_location_id: shop.second,
        to_location_id: shop.first,
        quantity: 1.0,
        note: None,
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        for _ in 0..15 {
            // The edit hands back both locations' stock and takes it again;
            // the moves keep coming for as long as it runs, since most of an
            // edit happens before it reaches the stock.
            let (edited, ()) = tokio::join!(
                service::update_invoice(
                    &state,
                    created.id,
                    serde_json::from_value(sale(&shop)).unwrap(),
                    "staff",
                    true
                ),
                async {
                    for _ in 0..6 {
                        let moved = products::transfer_stock(
                            &pool,
                            shop.product,
                            &product_move,
                            &Actor::NONE,
                        )
                        .await;
                        assert_eq!(moved.unwrap(), products::TransferResult::Transferred);
                    }
                }
            );
            edited.unwrap();
        }
    })
    .await
    .unwrap();
    assert_eq!(quantities(&pool, &shop).await, (2000.0 - 2.0, 2000.0 - 2.0));
}
