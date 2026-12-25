//! The invoices and orders toolbars' "search everything" box, against a real
//! database: references by prefix, bare numbers, phones and names.

use crate::{list::ListParams, test_support};
use sqlx::PgPool;
use uuid::Uuid;

fn search(query: &str) -> ListParams {
    ListParams {
        page: 1,
        per_page: Some(50),
        filters: serde_json::from_value(serde_json::json!([
            {"id":"search","value":query,"variant":"text","operator":"iLike"},
        ]))
        .unwrap(),
        ..Default::default()
    }
}

async fn number(pool: &PgPool, sql: &str, id: Uuid) -> i64 {
    sqlx::query_scalar(sql)
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn sorted(mut ids: Vec<Uuid>) -> Vec<Uuid> {
    ids.sort();
    ids
}

#[sqlx::test]
async fn the_search_box_finds_invoices_and_orders_by_any_reference(pool: PgPool) {
    // A tailoring sale of two garments for "First Customer" (33112233)…
    let (sale, orders, pickup, _) = test_support::invoice(&pool, 2, false).await;
    // …one of which came back on a repair invoice…
    test_support::collect(&pool, orders[0]).await;
    test_support::repair(&pool, orders[0], "Loose hem", 5.0, "open").await;
    let repair: Uuid = sqlx::query_scalar("SELECT id FROM invoices WHERE kind = 'repair'")
        .fetch_one(&pool)
        .await
        .unwrap();
    // …and a retail sale to someone whose number is stored with a country code.
    let buyer: Uuid = sqlx::query_scalar(
        "INSERT INTO customers(name,mobile_no) VALUES('Retail Buyer','+973 3399 8877') RETURNING id",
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

    let invoice_number = "SELECT invoice_number::bigint FROM invoices WHERE id = $1";
    let sale_number = number(&pool, invoice_number, sale).await;
    let repair_number = number(&pool, invoice_number, repair).await;
    // The two series are numbered apart, so the first of each shares a number:
    // exactly the case the prefixes exist to tell apart.
    assert_eq!(sale_number, repair_number);
    let second_order = number(
        &pool,
        "SELECT order_number::bigint FROM orders WHERE id = $1",
        orders[1],
    )
    .await;
    let first_order = number(
        &pool,
        "SELECT order_number::bigint FROM orders WHERE id = $1",
        orders[0],
    )
    .await;
    let buyer_number = number(
        &pool,
        "SELECT customer_number FROM customers WHERE id = $1",
        buyer,
    )
    .await;
    let state = test_support::state(pool, None, None).await;

    let invoices = |query: String| {
        let state = state.clone();
        async move {
            let page = crate::features::invoices::service::list_invoices(&state, &search(&query))
                .await
                .unwrap();
            sorted(page.data.iter().map(|invoice| invoice.id).collect())
        }
    };
    let both = sorted(vec![sale, repair]);

    assert_eq!(invoices(format!("INV-{sale_number}")).await, vec![sale]);
    assert_eq!(invoices(format!("rep {repair_number}")).await, vec![repair]);
    // A bare number tries every series: the sale and the repair invoice
    // both carry it, and nothing else does.
    assert_eq!(invoices(format!("{sale_number}")).await, both);
    // A garment's number finds its sale and the repair it came back on.
    assert_eq!(invoices(format!("ORD-{first_order}")).await, both);
    assert_eq!(invoices(format!("ORD-{second_order}")).await, vec![sale]);
    assert_eq!(invoices(format!("C-{buyer_number}")).await, vec![retail]);
    // Phones by their last digits, with or without the country code, and
    // whichever side stored it.
    assert_eq!(invoices("8877".to_string()).await, vec![retail]);
    assert_eq!(invoices("33998877".to_string()).await, vec![retail]);
    assert_eq!(invoices("+973 3311 2233".to_string()).await, both);
    assert_eq!(invoices("retail".to_string()).await, vec![retail]);
    assert!(invoices("no such name".to_string()).await.is_empty());
    // `%` and `_` are characters to find, not wildcards.
    assert!(invoices("Retail%".to_string()).await.is_empty());
    assert!(invoices("Retail_Buyer".to_string()).await.is_empty());

    let found_orders = |query: String| {
        let state = state.clone();
        async move {
            let page = super::service::list_orders(&state, &search(&query))
                .await
                .unwrap();
            sorted(page.data.iter().map(|order| order.id).collect())
        }
    };
    let all = sorted(orders.clone());

    assert_eq!(found_orders(format!("INV-{sale_number}")).await, all);
    assert_eq!(
        found_orders(format!("REP-{repair_number}")).await,
        vec![orders[0]]
    );
    assert_eq!(
        found_orders(format!("ORD-{second_order}")).await,
        vec![orders[1]]
    );
    assert_eq!(found_orders("2233".to_string()).await, all);
    assert_eq!(found_orders("First".to_string()).await, all);
    assert!(found_orders(format!("C-{buyer_number}")).await.is_empty());
}
