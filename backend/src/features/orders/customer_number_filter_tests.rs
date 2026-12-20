//! The invoices and orders lists both filter by the customer's number (the
//! `C-<n>` staff read off the customer page).

use crate::{list::ListParams, test_support};
use sqlx::PgPool;
use uuid::Uuid;

fn by_customer_number(operator: &str, number: i64) -> ListParams {
    ListParams {
        page: 1,
        per_page: Some(20),
        filters: serde_json::from_value(serde_json::json!([
            {"id":"customerNumber","value":number.to_string(),"variant":"number","operator":operator},
        ]))
        .unwrap(),
        ..Default::default()
    }
}

async fn customer_number(pool: &PgPool, sql: &str, id: Uuid) -> i64 {
    sqlx::query_scalar(sql)
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test]
async fn invoices_and_orders_filter_by_customer_number(pool: PgPool) {
    // A tailoring invoice, whose customer comes from its orders' measurements…
    let (tailoring, orders, pickup, _) = test_support::invoice(&pool, 1, false).await;
    let tailored = customer_number(
        &pool,
        "SELECT c.customer_number FROM orders o JOIN measurements m ON m.id = o.measurement_id \
         JOIN customers c ON c.id = m.customer_id WHERE o.id = $1",
        orders[0],
    )
    .await;
    // …and a retail sale billed straight to another customer.
    let buyer: Uuid = sqlx::query_scalar(
        "INSERT INTO customers(name,mobile_no) VALUES('Retail Buyer','33998877') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let retail: Uuid = sqlx::query_scalar(
        "INSERT INTO invoices(branch_id,customer_id,total_price,vat_rate,taxable_amount,vat_amount) \
         VALUES($1,$2,0,0.10,0,0) RETURNING id",
    )
    .bind(pickup)
    .bind(buyer)
    .fetch_one(&pool)
    .await
    .unwrap();
    let bought = customer_number(
        &pool,
        "SELECT customer_number FROM customers WHERE id = $1",
        buyer,
    )
    .await;
    let state = test_support::state(pool, None, None).await;

    for (number, expected) in [(tailored, tailoring), (bought, retail)] {
        let page = crate::features::invoices::service::list_invoices(
            &state,
            &by_customer_number("eq", number),
        )
        .await
        .unwrap();
        let ids: Vec<Uuid> = page.data.iter().map(|invoice| invoice.id).collect();
        assert_eq!(ids, vec![expected], "C-{number}");
        assert_eq!(page.data[0].customers[0].customer_number, Some(number));
    }
    let others = crate::features::invoices::service::list_invoices(
        &state,
        &by_customer_number("ne", tailored),
    )
    .await
    .unwrap();
    assert_eq!(
        others
            .data
            .iter()
            .map(|invoice| invoice.id)
            .collect::<Vec<_>>(),
        vec![retail]
    );

    let page = super::service::list_orders(&state, &by_customer_number("eq", tailored))
        .await
        .unwrap();
    assert_eq!(
        page.data.iter().map(|order| order.id).collect::<Vec<_>>(),
        orders
    );
    let none = super::service::list_orders(&state, &by_customer_number("eq", bought))
        .await
        .unwrap();
    assert_eq!(none.total, 0);
}

#[sqlx::test]
async fn orders_filter_by_customer_id(pool: PgPool) {
    let (_, orders, _, _) = test_support::invoice(&pool, 2, false).await;
    let customer: Uuid = sqlx::query_scalar(
        "SELECT m.customer_id FROM orders o JOIN measurements m ON m.id = o.measurement_id \
         WHERE o.id = $1",
    )
    .bind(orders[0])
    .fetch_one(&pool)
    .await
    .unwrap();
    let state = test_support::state(pool, None, None).await;
    let by_id = |id: Uuid| ListParams {
        page: 1,
        per_page: Some(20),
        filters: serde_json::from_value(serde_json::json!([
            {"id":"customerId","value":id.to_string(),"variant":"text","operator":"eq"},
        ]))
        .unwrap(),
        ..Default::default()
    };

    let page = super::service::list_orders(&state, &by_id(customer))
        .await
        .unwrap();
    let mut ids: Vec<Uuid> = page.data.iter().map(|order| order.id).collect();
    ids.sort();
    let mut expected = orders.clone();
    expected.sort();
    assert_eq!(ids, expected);
    let none = super::service::list_orders(&state, &by_id(Uuid::nil()))
        .await
        .unwrap();
    assert_eq!(none.total, 0);
}
