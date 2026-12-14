use axum::http::StatusCode;
use sqlx::PgPool;
use uuid::Uuid;

use super::{repository, service, types::Step};
use crate::{error::AppError, test_support};

/// Records the given stages (by name) as done on an order.
async fn record(db: &PgPool, order: Uuid, names: &[&str]) {
    sqlx::query(
        "INSERT INTO order_stage_progress(order_id,stage_id,status)
         SELECT $1,id,'done' FROM order_stages WHERE name = ANY($2)",
    )
    .bind(order)
    .bind(names)
    .execute(db)
    .await
    .unwrap();
}

#[sqlx::test]
async fn the_token_is_minted_once_and_reused(pool: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&pool, 1, false).await;
    let first = repository::token_for_invoice(&pool, invoice).await.unwrap();
    let again = repository::token_for_invoice(&pool, invoice).await.unwrap();
    assert_eq!(first, again);
    assert_eq!(first.len(), 64);
    assert!(first.bytes().all(|b| b.is_ascii_hexdigit()));

    let other: Uuid = sqlx::query_scalar(
        "INSERT INTO invoices(total_price,vat_rate,taxable_amount,vat_amount) VALUES(0,0.10,0,0) RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_ne!(
        repository::token_for_invoice(&pool, other).await.unwrap(),
        first
    );
}

#[sqlx::test]
async fn each_garment_moves_through_booked_stitching_and_ready(pool: PgPool) {
    let (invoice, orders, _, pickup) = test_support::invoice(&pool, 3, false).await;
    let state = test_support::state(pool.clone(), None, None).await;
    let token = repository::token_for_invoice(&pool, invoice).await.unwrap();

    // The seeded catalog flags "stitching" (third) as the milestone.
    record(&pool, orders[1], &["order cutting", "cutting"]).await;
    test_support::finish_stages(&pool, orders[2], pickup).await;
    sqlx::query("UPDATE orders SET status='ready', ready_at=now() WHERE id=$1")
        .bind(orders[2])
        .execute(&pool)
        .await
        .unwrap();

    let tracking = service::invoice_tracking(&state, &token).await.unwrap();
    assert_eq!(tracking.invoice_reference, "INV-1");
    let steps: Vec<Step> = tracking.orders.iter().map(|o| o.step).collect();
    assert_eq!(steps, [Step::Booked, Step::Stitching, Step::Ready]);

    // Staff move the milestone to a later stage: the middle garment hasn't
    // reached it yet, with no change to its own records.
    sqlx::query("UPDATE order_stages SET customer_milestone = (name = 'ironing')")
        .execute(&pool)
        .await
        .unwrap();
    let tracking = service::invoice_tracking(&state, &token).await.unwrap();
    assert_eq!(tracking.orders[1].step, Step::Booked);
}

#[sqlx::test]
async fn unknown_and_malformed_tokens_are_not_found(pool: PgPool) {
    let state = test_support::state(pool.clone(), None, None).await;
    for token in ["nope", &"a".repeat(64), &"A".repeat(64)] {
        let error = service::invoice_tracking(&state, token).await.unwrap_err();
        assert!(matches!(error, AppError::NotFound(_)), "{token}: {error:?}");
    }
}

#[sqlx::test]
async fn the_public_page_needs_no_login_and_shows_no_personal_details(pool: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&pool, 2, false).await;
    let token = repository::token_for_invoice(&pool, invoice).await.unwrap();
    let state = test_support::state(pool.clone(), None, None).await;
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/api", socket.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(socket, crate::app::router(state))
            .await
            .unwrap();
    });
    let client = reqwest::Client::new();

    let response = client
        .get(format!("{url}/track/{token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .starts_with("text/html"));
    let page = response.text().await.unwrap();
    assert!(page.contains("INV-1"));
    let company = &crate::config::Config::from_env().invoice_branding.name_en;
    assert!(page.contains(&format!("<small>{company}</small>")));
    assert_eq!(page.matches("class=\"order\"").count(), 2);
    assert!(page.contains("aria-current=\"step\""));
    // The fixture's customer and their number stay off a page anyone with
    // the link can open.
    assert!(!page.contains("First Customer"));
    assert!(!page.contains("33112233"));

    let missing = client
        .get(format!("{url}/track/{}", "0".repeat(64)))
        .send()
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert!(missing.text().await.unwrap().contains("<html"));
}
