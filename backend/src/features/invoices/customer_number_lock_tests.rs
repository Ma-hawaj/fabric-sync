//! An invoice that adds a customer takes the customer number counter before
//! any other lock, so it can't deadlock with another transaction (or an
//! import) holding the counter and waiting for an invoice lock.
use super::{
    service,
    vat_snapshot_tests::{fixture, input, state},
};
use serde_json::json;
use sqlx::PgPool;
use std::time::Duration;

/// Holds the customer number counter, runs `blocked` until it waits on it,
/// then checks `probe` (a NOWAIT lock) is still free: the blocked transaction
/// took nothing before the counter.
async fn assert_counter_is_first_lock<F>(pool: &PgPool, blocked: F, probe: &str, bind: uuid::Uuid)
where
    F: std::future::Future<Output = Result<(), crate::error::AppError>> + Send + 'static,
{
    let mut holder = pool.begin().await.unwrap();
    sqlx::query("SELECT 1 FROM customer_number_counter FOR UPDATE")
        .execute(&mut *holder)
        .await
        .unwrap();
    let task = tokio::spawn(blocked);
    let mut waiting = false;
    for _ in 0..200 {
        waiting = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock')",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        if waiting {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(waiting, "the invoice never waited for the customer counter");

    let mut other = pool.begin().await.unwrap();
    sqlx::query(probe)
        .bind(bind)
        .execute(&mut *other)
        .await
        .expect("the invoice took this lock before the customer counter");
    other.rollback().await.unwrap();

    holder.commit().await.unwrap();
    task.await.unwrap().unwrap();
}

#[sqlx::test]
async fn new_customer_invoice_takes_the_customer_counter_first(pool: PgPool) {
    let (_, payload) = fixture(&pool).await;
    let app = state(&pool, "0.10", "5").await;
    let create = async move {
        service::create_invoice(&app, input(payload), "staff")
            .await
            .map(|_| ())
    };
    assert_counter_is_first_lock(
        &pool,
        create,
        "SELECT 1 FROM invoice_number_counters WHERE kind = 'sale' AND $1::uuid IS NOT NULL FOR UPDATE NOWAIT",
        uuid::Uuid::nil(),
    )
    .await;
}

#[sqlx::test]
async fn invoice_edit_adding_a_customer_takes_the_customer_counter_first(pool: PgPool) {
    let (_, mut payload) = fixture(&pool).await;
    let app = state(&pool, "0.10", "5").await;
    let created = service::create_invoice(&app, input(payload.clone()), "staff")
        .await
        .unwrap();
    let editing = service::get_invoice_for_edit(&app, created.id)
        .await
        .unwrap();
    let mut added = payload["customers"][0].clone();
    added["newCustomer"] = json!({"name": "Added buyer", "mobileNo": "33445566"});
    payload["customers"][0]["newCustomer"] = json!(null);
    payload["customers"][0]["existingCustomerId"] =
        json!(editing.customers[0].existing_customer_id);
    payload["customers"][0]["orders"][0]["originalOrderId"] =
        json!(editing.customers[0].orders[0].original_order_id);
    payload["customers"]
        .as_array_mut()
        .unwrap()
        .insert(0, added);
    let invoice = created.id;
    let edit = async move {
        service::update_invoice(&app, invoice, input(payload), "staff", true)
            .await
            .map(|_| ())
    };
    assert_counter_is_first_lock(
        &pool,
        edit,
        "SELECT 1 FROM invoices WHERE id = $1 FOR UPDATE NOWAIT",
        invoice,
    )
    .await;
}
