//! A retail-only invoice (no orders, so no customer block) can create its
//! buyer as it is saved, so the invoice has someone to be sent to.
use super::service;
use crate::{error::AppError, test_support};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

async fn retail_payload(pool: &PgPool) -> Value {
    let (_, _, stock, _) = test_support::invoice(pool, 0, false).await;
    let product: Uuid =
        sqlx::query_scalar("INSERT INTO products(name,unit_price) VALUES('Shirt',20) RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,10)")
        .bind(product)
        .bind(stock)
        .execute(pool)
        .await
        .unwrap();
    json!({
        "expectedVatRate": 0.1, "discountUnit": "amount", "issuingBranchId": stock,
        "branchId": stock, "collectionMethod": "pickup",
        "products": [{ "productId": product, "branchId": stock, "quantity": 1, "unitPrice": 20 }]
    })
}

#[sqlx::test]
async fn a_retail_invoice_creates_its_buyer(pool: PgPool) {
    let mut payload = retail_payload(&pool).await;
    payload["newCustomer"] =
        json!({"name": " Walk-in Ali ", "mobileNo": "33221100", "address": "Road 1"});
    let state = test_support::state(pool.clone(), None, None).await;
    let created = service::create_invoice(
        &state,
        serde_json::from_value(payload.clone()).unwrap(),
        "staff",
    )
    .await
    .unwrap();

    let detail = service::get_invoice(&state, created.id).await.unwrap();
    let buyer = detail.buyer.expect("the new customer is the buyer");
    assert_eq!(buyer.name, "Walk-in Ali");
    assert_eq!(buyer.mobile_no, "33221100");
    assert_eq!(buyer.address.as_deref(), Some("Road 1"));
    let number: Option<i64> =
        sqlx::query_scalar("SELECT customer_number FROM customers WHERE id = $1")
            .bind(buyer.customer_id.unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(number.is_some());

    // The same person again is a readable 409, not a second row.
    assert!(matches!(
        service::create_invoice(&state, serde_json::from_value(payload).unwrap(), "staff").await,
        Err(AppError::Conflict(_))
    ));
}

#[sqlx::test]
async fn an_edit_can_create_the_buyer(pool: PgPool) {
    let mut payload = retail_payload(&pool).await;
    let state = test_support::state(pool.clone(), None, None).await;
    let created = service::create_invoice(
        &state,
        serde_json::from_value(payload.clone()).unwrap(),
        "staff",
    )
    .await
    .unwrap();
    assert!(service::get_invoice(&state, created.id)
        .await
        .unwrap()
        .buyer
        .is_none());

    payload["newCustomer"] = json!({"name": "Sara", "mobileNo": "33998877"});
    service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(payload).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();
    let buyer = service::get_invoice(&state, created.id)
        .await
        .unwrap()
        .buyer
        .unwrap();
    assert_eq!(buyer.name, "Sara");
}

#[sqlx::test]
async fn a_buyer_is_either_existing_or_new(pool: PgPool) {
    let mut payload = retail_payload(&pool).await;
    let existing: Uuid = sqlx::query_scalar(
        "INSERT INTO customers(name,mobile_no) VALUES('Known','33445566') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    payload["customerId"] = json!(existing);
    payload["newCustomer"] = json!({"name": "Sara", "mobileNo": "33998877"});
    let state = test_support::state(pool.clone(), None, None).await;
    assert!(matches!(
        service::create_invoice(&state, serde_json::from_value(payload).unwrap(), "staff").await,
        Err(AppError::BadRequest(_))
    ));
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM customers WHERE name = 'Sara'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test]
async fn a_new_buyer_is_refused_beside_customer_blocks(pool: PgPool) {
    let (_, mut payload) = super::vat_snapshot_tests::fixture(&pool).await;
    payload["newCustomer"] = json!({"name": "Hidden", "mobileNo": "33887766"});
    let app = super::vat_snapshot_tests::state(&pool, "0.10", "5").await;
    assert!(matches!(
        service::create_invoice(&app, super::vat_snapshot_tests::input(payload), "staff").await,
        Err(AppError::BadRequest(_))
    ));
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM customers WHERE name = 'Hidden'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}
