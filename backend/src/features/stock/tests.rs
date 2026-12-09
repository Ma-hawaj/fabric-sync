//! Database tests for the stock ledger: every path that changes a quantity
//! leaves a correctly attributed movement, and the ledger always sums to the
//! stock it describes.
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use super::{service, types::ConfirmStocktakeInput};
use crate::{
    error::AppError,
    features::{
        invoices::service as invoices, materials::service as materials,
        products::service as products, returns::service as returns,
    },
    list::{parse, ListParams, RawListParams},
    state::AppState,
    stock_ledger::Actor,
    test_support,
};

fn actor() -> Actor {
    Actor {
        id: Some("user-7".into()),
        name: Some("Huda".into()),
    }
}

fn params(value: serde_json::Value) -> ListParams {
    let raw: RawListParams = serde_json::from_value(value).unwrap();
    parse(raw).unwrap()
}

fn filter(id: &str, value: serde_json::Value, variant: &str, operator: &str) -> ListParams {
    params(json!({
        "filters": json!([{ "id": id, "value": value, "variant": variant, "operator": operator }])
            .to_string(),
    }))
}

#[derive(Debug, sqlx::FromRow)]
struct Row {
    reason: String,
    quantity_change: f64,
    balance: f64,
    branch_id: Uuid,
    invoice_id: Option<Uuid>,
    invoice_item_id: Option<Uuid>,
    order_id: Option<Uuid>,
    return_line_id: Option<Uuid>,
    transfer_id: Option<Uuid>,
    stocktake_id: Option<Uuid>,
    actor_id: Option<String>,
    actor_name: Option<String>,
    note: Option<String>,
}

/// An item's movements, oldest first.
async fn movements(pool: &PgPool, item: Uuid) -> Vec<Row> {
    sqlx::query_as(
        "SELECT reason, quantity_change::float8 AS quantity_change, balance::float8 AS balance,
            branch_id, invoice_id, invoice_item_id, order_id, return_line_id, transfer_id,
            stocktake_id, actor_id, actor_name, note
        FROM stock_movements WHERE material_id = $1 OR product_id = $1
        ORDER BY created_at, id",
    )
    .bind(item)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Every stock row whose ledger does not sum to its quantity, or whose latest
/// movement's balance is not its quantity. Empty means the ledger is whole.
async fn ledger_mismatches(pool: &PgPool) -> Vec<(Uuid, Uuid, f64, f64)> {
    sqlx::query_as(
        r#"
        WITH stock AS (
            SELECT material_id AS item_id, branch_id, quantity FROM material_stock
            UNION ALL
            SELECT product_id, branch_id, quantity FROM product_stock
        ), ledger AS (
            SELECT COALESCE(material_id, product_id) AS item_id, branch_id,
                sum(quantity_change) AS total,
                (array_agg(balance ORDER BY created_at DESC, id DESC))[1] AS last_balance
            FROM stock_movements GROUP BY 1, 2
        )
        SELECT s.item_id, s.branch_id, s.quantity::float8, COALESCE(l.total, 0)::float8
        FROM stock s
        LEFT JOIN ledger l USING (item_id, branch_id)
        WHERE s.quantity <> COALESCE(l.total, 0)
            OR (l.item_id IS NOT NULL AND l.last_balance <> s.quantity)
        "#,
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn branch(pool: &PgPool, name: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO branch(name, receives_orders, holds_stock, produces_orders)
        VALUES ($1, true, true, true) RETURNING id",
    )
    .bind(name)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn quantity(pool: &PgPool, table: &str, item: Uuid, location: Uuid) -> f64 {
    let column = if table == "material_stock" {
        "material_id"
    } else {
        "product_id"
    };
    sqlx::query_scalar(&format!(
        "SELECT COALESCE(sum(quantity), 0)::float8 FROM {table} WHERE {column} = $1 AND branch_id = $2"
    ))
    .bind(item)
    .bind(location)
    .fetch_one(pool)
    .await
    .unwrap()
}

struct Fixture {
    state: AppState,
    shop: Uuid,
    store: Uuid,
    material: Uuid,
    product: Uuid,
}

async fn fixture(pool: &PgPool) -> Fixture {
    let state = test_support::state(pool.clone(), None, None).await;
    let shop = branch(pool, "Shop").await;
    let store = branch(pool, "Store").await;
    let material = materials::create_material(
        &state,
        serde_json::from_value(json!({
            "name": "Linen", "unit": "meters",
            "juniorPrice": 10, "normalPrice": 20, "largePrice": 30,
            "entries": [{ "locationId": shop, "quantity": 20 }],
        }))
        .unwrap(),
        &actor(),
    )
    .await
    .unwrap()
    .id;
    let product = products::create_product(
        &state,
        serde_json::from_value(json!({
            "name": "Cufflinks", "unitPrice": 5,
            "entries": [{ "locationId": shop, "quantity": 10 }],
        }))
        .unwrap(),
        &actor(),
    )
    .await
    .unwrap()
    .id;
    Fixture {
        state,
        shop,
        store,
        material,
        product,
    }
}

#[sqlx::test]
async fn stock_screens_write_attributed_movements(pool: PgPool) {
    let f = fixture(&pool).await;

    materials::add_stock(
        &f.state,
        f.material,
        serde_json::from_value(json!({
            "entries": [{ "locationId": f.store, "quantity": 5 }],
            "note": "Delivery 42",
        }))
        .unwrap(),
        &actor(),
    )
    .await
    .unwrap();
    materials::remove_stock(
        &f.state,
        f.material,
        serde_json::from_value(json!({ "entries": [{ "locationId": f.shop, "quantity": 1.5 }] }))
            .unwrap(),
        &actor(),
    )
    .await
    .unwrap();
    materials::transfer_stock(
        &f.state,
        f.material,
        serde_json::from_value(json!({
            "fromLocationId": f.shop, "toLocationId": f.store, "quantity": 2,
        }))
        .unwrap(),
        &actor(),
    )
    .await
    .unwrap();
    products::add_stock(
        &f.state,
        f.product,
        serde_json::from_value(json!({ "entries": [{ "locationId": f.store, "quantity": 3 }] }))
            .unwrap(),
        &actor(),
    )
    .await
    .unwrap();

    let rows = movements(&pool, f.material).await;
    let summary: Vec<_> = rows
        .iter()
        .map(|row| (row.reason.as_str(), row.quantity_change, row.balance))
        .collect();
    assert_eq!(
        summary,
        [
            ("receipt", 20.0, 20.0),
            ("receipt", 5.0, 5.0),
            ("adjustment", -1.5, 18.5),
            ("transfer_out", -2.0, 16.5),
            ("transfer_in", 2.0, 7.0),
        ]
    );
    assert!(rows
        .iter()
        .all(|row| row.actor_id.as_deref() == Some("user-7")
            && row.actor_name.as_deref() == Some("Huda")));
    assert_eq!(rows[1].note.as_deref(), Some("Delivery 42"));
    assert_eq!(rows[1].branch_id, f.store);
    // Both legs of a transfer share one id, and nothing else has one.
    assert!(rows[3].transfer_id.is_some());
    assert_eq!(rows[3].transfer_id, rows[4].transfer_id);
    assert!(rows[..3].iter().all(|row| row.transfer_id.is_none()));

    let product_rows = movements(&pool, f.product).await;
    assert_eq!(product_rows.len(), 2);
    assert!(product_rows.iter().all(|row| row.reason == "receipt"));

    // A refused removal writes nothing.
    assert!(materials::remove_stock(
        &f.state,
        f.material,
        serde_json::from_value(json!({ "entries": [{ "locationId": f.shop, "quantity": 500 }] }))
            .unwrap(),
        &actor(),
    )
    .await
    .is_err());
    assert_eq!(movements(&pool, f.material).await.len(), 5);
    assert!(ledger_mismatches(&pool).await.is_empty());
}

fn sale(f: &Fixture, material_line: f64, product_line: f64) -> serde_json::Value {
    json!({
        "expectedVatRate": 0.1, "discountUnit": "amount",
        "materials": [{ "materialId": f.material, "branchId": f.shop, "quantity": material_line, "unitPrice": 11.0 }],
        "products": [{ "productId": f.product, "branchId": f.shop, "quantity": product_line, "unitPrice": 5.0 }],
    })
}

#[sqlx::test]
async fn sales_edits_returns_and_cancellations_reference_their_source(pool: PgPool) {
    let f = fixture(&pool).await;
    crate::seed::run_reference_data(&pool).await.unwrap();

    // A sale with a garment cut from shop fabric, a fabric line and a product.
    let mut payload = sale(&f, 2.0, 3.0);
    payload["customers"] = json!([{
        "newCustomer": { "name": "Buyer", "mobileNo": "33445566" },
        "measurement": { "date": "2026-11-06", "type": "body", "fit": "medium" },
        "orders": [{ "materialId": f.material, "materialLocationId": f.shop,
            "productionLocationId": f.shop, "materialAmount": 3 }],
    }]);
    let created =
        invoices::create_invoice(&f.state, serde_json::from_value(payload).unwrap(), &actor())
            .await
            .unwrap();
    assert_eq!(
        quantity(&pool, "material_stock", f.material, f.shop).await,
        15.0
    );

    let order: Uuid = sqlx::query_scalar("SELECT id FROM orders WHERE invoice_id = $1")
        .bind(created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    let items: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id, kind FROM invoice_items WHERE invoice_id = $1 ORDER BY kind")
            .bind(created.id)
            .fetch_all(&pool)
            .await
            .unwrap();
    let rows = movements(&pool, f.material).await;
    let sales: Vec<_> = rows.iter().filter(|row| row.reason == "sale").collect();
    assert_eq!(sales.len(), 2);
    assert!(
        sales
            .iter()
            .all(|row| row.invoice_id == Some(created.id)
                && row.actor_name.as_deref() == Some("Huda"))
    );
    let garment = sales.iter().find(|row| row.order_id.is_some()).unwrap();
    assert_eq!(
        (garment.order_id, garment.quantity_change),
        (Some(order), -3.0)
    );
    let fabric = sales
        .iter()
        .find(|row| row.invoice_item_id.is_some())
        .unwrap();
    assert_eq!(fabric.invoice_item_id, Some(items[0].0));
    assert_eq!(fabric.quantity_change, -2.0);
    let product_sale = movements(&pool, f.product).await.pop().unwrap();
    assert_eq!(product_sale.reason, "sale");
    assert_eq!(product_sale.invoice_item_id, Some(items[1].0));
    assert_eq!(
        (product_sale.quantity_change, product_sale.balance),
        (-3.0, 7.0)
    );

    // An edit hands back what the old lines took and takes the new amounts.
    invoices::update_invoice_as(
        &f.state,
        created.id,
        serde_json::from_value(sale(&f, 1.0, 1.0)).unwrap(),
        &actor(),
    )
    .await
    .unwrap();
    let edits: Vec<_> = movements(&pool, f.material)
        .await
        .into_iter()
        .filter(|row| row.reason == "sale_edit")
        .map(|row| (row.quantity_change, row.invoice_id))
        .collect();
    assert_eq!(
        edits,
        [
            (3.0, Some(created.id)),
            (2.0, Some(created.id)),
            (-1.0, Some(created.id))
        ]
    );
    assert_eq!(
        quantity(&pool, "material_stock", f.material, f.shop).await,
        19.0
    );
    assert!(ledger_mismatches(&pool).await.is_empty());

    // A restocked return lands at the chosen location, pointing at its line.
    let product_item: Uuid = sqlx::query_scalar(
        "SELECT id FROM invoice_items WHERE invoice_id = $1 AND kind = 'product'",
    )
    .bind(created.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    returns::create_return(
        &f.state,
        created.id,
        serde_json::from_value(json!({
            "requestId": Uuid::new_v4(), "reason": "Wrong size",
            "lines": [{ "lineId": product_item, "quantity": 1, "restock": true, "restockLocationId": f.store }],
        }))
        .unwrap(),
        &actor(),
    )
    .await
    .unwrap();
    let returned = movements(&pool, f.product).await.pop().unwrap();
    assert_eq!(returned.reason, "return");
    assert_eq!(
        (returned.branch_id, returned.quantity_change),
        (f.store, 1.0)
    );
    assert_eq!(returned.invoice_item_id, Some(product_item));
    assert!(returned.return_line_id.is_some());
    assert_eq!(returned.note.as_deref(), Some("Wrong size"));
    assert!(ledger_mismatches(&pool).await.is_empty());
}

#[sqlx::test]
async fn cancelling_an_order_records_the_restored_fabric(pool: PgPool) {
    let f = fixture(&pool).await;
    crate::seed::run_reference_data(&pool).await.unwrap();
    let created = invoices::create_invoice(
        &f.state,
        serde_json::from_value(json!({
            "expectedVatRate": 0.1, "discountUnit": "amount",
            "customers": [{
                "newCustomer": { "name": "Buyer", "mobileNo": "33445566" },
                "measurement": { "date": "2026-11-06", "type": "body", "fit": "medium" },
                "orders": [{ "materialId": f.material, "materialLocationId": f.shop,
                    "productionLocationId": f.shop, "materialAmount": 3 }],
            }],
        }))
        .unwrap(),
        "staff",
    )
    .await
    .unwrap();
    let order: Uuid = sqlx::query_scalar("SELECT id FROM orders WHERE invoice_id = $1")
        .bind(created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    returns::cancel_order(
        &f.state,
        order,
        serde_json::from_value(json!({
            "requestId": Uuid::new_v4(), "reason": "Customer changed mind",
            "retainedCharge": 0, "restoredMaterialQuantity": 3,
            "workChargeConfirmed": false, "unusedMaterialConfirmed": true,
        }))
        .unwrap(),
        &actor(),
    )
    .await
    .unwrap();
    let restored = movements(&pool, f.material).await.pop().unwrap();
    assert_eq!(restored.reason, "cancellation");
    assert_eq!((restored.quantity_change, restored.balance), (3.0, 20.0));
    assert_eq!(restored.order_id, Some(order));
    assert_eq!(restored.invoice_id, Some(created.id));
    assert!(restored.return_line_id.is_some());
    // The sale itself was attributed to the bare subject the service was given.
    let sold = movements(&pool, f.material)
        .await
        .into_iter()
        .find(|row| row.reason == "sale")
        .unwrap();
    assert_eq!(
        (sold.actor_id.as_deref(), sold.actor_name),
        (Some("staff"), None)
    );
    assert!(ledger_mismatches(&pool).await.is_empty());
}

#[sqlx::test]
async fn a_write_without_context_is_still_recorded(pool: PgPool) {
    let f = fixture(&pool).await;
    sqlx::query("UPDATE material_stock SET quantity = quantity - 4 WHERE material_id = $1")
        .bind(f.material)
        .execute(&pool)
        .await
        .unwrap();
    let last = movements(&pool, f.material).await.pop().unwrap();
    assert_eq!(
        (last.reason.as_str(), last.quantity_change),
        ("other", -4.0)
    );
    assert_eq!(last.actor_id, None);
    // The ledger itself cannot be rewritten.
    assert!(sqlx::query("UPDATE stock_movements SET note = 'x'")
        .execute(&pool)
        .await
        .is_err());
    assert!(sqlx::query("DELETE FROM stock_movements")
        .execute(&pool)
        .await
        .is_err());
    assert!(ledger_mismatches(&pool).await.is_empty());
}

fn count(f: &Fixture, material: (f64, f64), product: (f64, f64)) -> ConfirmStocktakeInput {
    serde_json::from_value(json!({
        "locationId": f.shop,
        "note": "Year end",
        "lines": [
            { "itemKind": "material", "itemId": f.material,
              "expectedQuantity": material.0, "countedQuantity": material.1 },
            { "itemKind": "product", "itemId": f.product,
              "expectedQuantity": product.0, "countedQuantity": product.1 },
        ],
    }))
    .unwrap()
}

#[sqlx::test]
async fn a_stocktake_sets_counted_quantities_atomically(pool: PgPool) {
    let f = fixture(&pool).await;

    let sheet = service::stocktake_sheet(&f.state, f.shop).await.unwrap();
    let linen = sheet.iter().find(|row| row.item_id == f.material).unwrap();
    assert_eq!((linen.system_quantity, linen.stocked), (20.0, true));
    let empty = service::stocktake_sheet(&f.state, f.store).await.unwrap();
    assert!(empty
        .iter()
        .all(|row| row.system_quantity == 0.0 && !row.stocked));

    // Stock moved after the sheet was read: nothing is written.
    let stale =
        service::confirm_stocktake(&f.state, count(&f, (19.0, 18.0), (10.0, 9.0)), &actor()).await;
    assert!(matches!(stale, Err(AppError::Conflict(_))));
    assert_eq!(
        quantity(&pool, "product_stock", f.product, f.shop).await,
        10.0
    );
    let headers: i64 = sqlx::query_scalar("SELECT count(*) FROM stocktakes")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(headers, 0);

    let confirmed =
        service::confirm_stocktake(&f.state, count(&f, (20.0, 18.75), (10.0, 10.0)), &actor())
            .await
            .unwrap();
    assert_eq!((confirmed.counted_lines, confirmed.adjusted_lines), (2, 1));
    assert_eq!(
        quantity(&pool, "material_stock", f.material, f.shop).await,
        18.75
    );
    let last = movements(&pool, f.material).await.pop().unwrap();
    assert_eq!(last.reason, "stocktake");
    assert_eq!((last.quantity_change, last.balance), (-1.25, 18.75));
    assert_eq!(last.stocktake_id, Some(confirmed.id));
    assert_eq!(last.note.as_deref(), Some("Year end"));
    // A matching count writes no movement.
    assert_eq!(movements(&pool, f.product).await.len(), 1);

    // Counting stock the system never recorded at a location creates its row.
    let found: ConfirmStocktakeInput = serde_json::from_value(json!({
        "locationId": f.store,
        "lines": [{ "itemKind": "product", "itemId": f.product, "expectedQuantity": 0, "countedQuantity": 2 }],
    }))
    .unwrap();
    service::confirm_stocktake(&f.state, found, &actor())
        .await
        .unwrap();
    assert_eq!(
        quantity(&pool, "product_stock", f.product, f.store).await,
        2.0
    );
    assert!(ledger_mismatches(&pool).await.is_empty());
}

#[sqlx::test]
async fn reorder_levels_flag_low_stock_in_the_lists(pool: PgPool) {
    let f = fixture(&pool).await;
    let low = |value: bool| filter("lowStock", json!(value), "boolean", "eq");

    let levels = |location: Uuid, level: Option<f64>| {
        serde_json::from_value(
            json!({ "levels": [{ "locationId": location, "reorderLevel": level }] }),
        )
        .unwrap()
    };
    let material =
        service::set_material_reorder_levels(&f.state, f.material, levels(f.shop, Some(25.0)))
            .await
            .unwrap();
    assert!(material.low_stock);
    assert_eq!(material.locations[0].reorder_level, Some(25.0));
    // A level at a location with no stock yet makes the item low there too.
    let product =
        service::set_product_reorder_levels(&f.state, f.product, levels(f.store, Some(1.0)))
            .await
            .unwrap();
    assert!(product.low_stock);
    assert_eq!(product.locations.len(), 2);
    assert_eq!(movements(&pool, f.product).await.len(), 1);

    let listed = materials::list_materials(&f.state, &low(true))
        .await
        .unwrap();
    assert_eq!(listed.total, 1);
    let groups = materials::list_groups(&f.state, &low(true)).await.unwrap();
    assert_eq!(groups.total, 1);
    assert_eq!(groups.data[0].low_stock_count, 1);
    assert_eq!(
        products::list_products(&f.state, &low(true))
            .await
            .unwrap()
            .total,
        1
    );

    service::set_material_reorder_levels(&f.state, f.material, levels(f.shop, None))
        .await
        .unwrap();
    service::set_product_reorder_levels(&f.state, f.product, levels(f.store, Some(0.0)))
        .await
        .unwrap();
    // At or below the level is low, so a level of 0 with nothing there still is.
    assert_eq!(
        materials::list_materials(&f.state, &low(true))
            .await
            .unwrap()
            .total,
        0
    );
    assert_eq!(
        products::list_products(&f.state, &low(true))
            .await
            .unwrap()
            .total,
        1
    );
    assert_eq!(
        materials::list_groups(&f.state, &low(false))
            .await
            .unwrap()
            .total,
        1
    );
}

#[sqlx::test]
async fn the_movements_list_filters_by_item_location_reason_and_date(pool: PgPool) {
    let f = fixture(&pool).await;
    materials::transfer_stock(
        &f.state,
        f.material,
        serde_json::from_value(json!({
            "fromLocationId": f.shop, "toLocationId": f.store, "quantity": 2,
        }))
        .unwrap(),
        &actor(),
    )
    .await
    .unwrap();

    let all = service::list_movements(&f.state, &ListParams::default())
        .await
        .unwrap();
    assert_eq!(all.total, 4);
    // Newest first by default.
    assert_eq!(all.data[0].reason, "transfer_in");
    assert_eq!(all.data[0].location, "Store");
    assert_eq!(all.data[0].item_name, "Linen");
    assert_eq!(all.data[0].unit.as_deref(), Some("meters"));

    let item = service::list_movements(&f.state, &filter("itemId", json!(f.product), "text", "eq"))
        .await
        .unwrap();
    assert_eq!(item.total, 1);
    assert_eq!(item.data[0].item_kind, "product");

    let reasons = service::list_movements(
        &f.state,
        &filter(
            "reason",
            json!(["transfer_out", "transfer_in"]),
            "multiSelect",
            "inArray",
        ),
    )
    .await
    .unwrap();
    assert_eq!(reasons.total, 2);

    let at_store = service::list_movements(
        &f.state,
        &filter("locationId", json!(f.store), "text", "eq"),
    )
    .await
    .unwrap();
    assert_eq!(at_store.total, 1);

    let today = chrono::Utc::now().date_naive();
    let dated = service::list_movements(
        &f.state,
        &filter(
            "createdAt",
            json!([today.to_string(), today.to_string()]),
            "dateRange",
            "isBetween",
        ),
    )
    .await
    .unwrap();
    assert_eq!(dated.total, 4);
    let searched = service::list_movements(
        &f.state,
        &filter("itemName", json!("cuff"), "text", "iLike"),
    )
    .await
    .unwrap();
    assert_eq!(searched.total, 1);
}
