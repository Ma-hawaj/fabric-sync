//! The "thank you for collecting" notice: requested when an invoice's last
//! order is handed over, previewed with a JPEG card, approved and sent like the
//! pickup notice.

use super::{attention, repository, service, types::*, worker};
use crate::{
    error::AppError,
    features::{invoices, orders},
    list::ListParams,
    test_support,
};
use axum::{body::Bytes, extract::State, routing::post, Json, Router};
use serde_json::{json, Value};
use sqlx::PgPool;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

async fn collected_requests(pool: &PgPool, invoice: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM notification_requests WHERE invoice_id=$1 AND kind='invoice_collected'",
    )
    .bind(invoice)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn prepare() -> PrepareInput {
    PrepareInput {
        repair_id: None,
        kind: "invoice_collected".into(),
        request_id: Uuid::new_v4(),
        resend_of: None,
    }
}

#[derive(Clone, Default)]
struct Provider {
    uploads: Arc<Mutex<Vec<Vec<u8>>>>,
    messages: Arc<Mutex<Vec<Value>>>,
}

async fn provider() -> (String, Provider) {
    async fn upload(State(p): State<Provider>, body: Bytes) -> Json<Value> {
        p.uploads.lock().unwrap().push(body.to_vec());
        Json(json!({"id":"media"}))
    }
    async fn message(State(p): State<Provider>, Json(value): Json<Value>) -> Json<Value> {
        p.messages.lock().unwrap().push(value);
        Json(json!({"messages":[{"id":"wamid.collected"}]}))
    }
    let p = Provider::default();
    let app = Router::new()
        .route("/media", post(upload))
        .route("/messages", post(message))
        .with_state(p.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, p)
}

#[sqlx::test]
async fn only_the_collection_that_completes_the_invoice_requests_a_thank_you(pool: PgPool) {
    let (invoice, orders, _, _) = test_support::invoice(&pool, 2, false).await;
    let state = test_support::state(pool.clone(), None, None).await;
    orders::service::collect_order(&state, orders[0], 0.0, None, "staff")
        .await
        .unwrap();
    assert_eq!(collected_requests(&pool, invoice).await, 0);
    orders::service::collect_order(&state, orders[1], 0.0, None, "staff")
        .await
        .unwrap();
    assert_eq!(collected_requests(&pool, invoice).await, 1);
    // Settling the already-collected invoice afterwards is not a new handover.
    invoices::service::collect_invoice(
        &state,
        invoice,
        Some(invoices::types::PaymentType::Cash),
        "staff",
    )
    .await
    .unwrap();
    assert_eq!(collected_requests(&pool, invoice).await, 1);
}

#[sqlx::test]
async fn collecting_the_whole_invoice_requests_a_thank_you_once(pool: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&pool, 2, false).await;
    let state = test_support::state(pool.clone(), None, None).await;
    invoices::service::collect_invoice(
        &state,
        invoice,
        Some(invoices::types::PaymentType::Cash),
        "staff",
    )
    .await
    .unwrap();
    assert_eq!(collected_requests(&pool, invoice).await, 1);
    invoices::service::collect_invoice(&state, invoice, None, "staff")
        .await
        .unwrap();
    assert_eq!(collected_requests(&pool, invoice).await, 1);
}

#[sqlx::test]
async fn the_thank_you_attaches_a_card_and_sends_once_approved(pool: PgPool) {
    let (invoice, orders, _, _) = test_support::invoice(&pool, 1, false).await;
    let (url, provider) = provider().await;
    let state = test_support::state(pool.clone(), None, Some(url)).await;
    assert!(matches!(
        service::prepare(&state, invoice, prepare(), "staff").await,
        Err(AppError::Conflict(_))
    ));
    assert!(!attention::list(&pool, &ListParams::default())
        .await
        .unwrap()
        .data
        .iter()
        .any(|row| row.kind == "invoice_collected"));

    orders::service::collect_order(&state, orders[0], 0.0, None, "staff")
        .await
        .unwrap();
    let queue = attention::list(&pool, &ListParams::default())
        .await
        .unwrap();
    let row = queue
        .data
        .iter()
        .find(|row| row.kind == "invoice_collected")
        .expect("the collected invoice is waiting for a thank-you");
    assert_eq!(row.invoice_id, Some(invoice));
    assert!(row.eligible && row.needs_attention);

    let draft = service::prepare(&state, invoice, prepare(), "staff")
        .await
        .unwrap();
    assert_eq!(draft.kind, "invoice_collected");
    assert_eq!(draft.snapshot.template_name, "invoice_collected_image_v1");
    assert!(draft.snapshot.body.contains("Thank you for collecting"));
    let attachment = repository::attachment(&pool, draft.artifact_id.unwrap())
        .await
        .unwrap();
    assert_eq!(attachment.mime_type, "image/jpeg");
    assert_eq!(attachment.filename, "collected-card.jpg");
    assert_eq!(
        image::load_from_memory(&attachment.content)
            .unwrap()
            .to_rgb8()
            .dimensions(),
        (1080, 1920)
    );
    // Preparing again reuses the same preview.
    assert_eq!(
        service::prepare(&state, invoice, prepare(), "staff")
            .await
            .unwrap()
            .id,
        draft.id
    );

    let selected = draft
        .recipients
        .iter()
        .map(|r| r.normalized_mobile.clone())
        .collect();
    service::approve(
        &state,
        draft.id,
        SendInput {
            preview_version: draft.preview_version,
            selected_mobiles: selected,
        },
        "staff",
        true,
    )
    .await
    .unwrap();
    worker::tick(&state).await.unwrap();
    worker::tick(&state).await.unwrap();
    let messages = provider.messages.lock().unwrap().clone();
    assert_eq!(messages.len(), 1);
    assert_eq!(
        messages[0]["template"]["name"],
        "invoice_collected_image_v1"
    );
    assert_eq!(provider.uploads.lock().unwrap().len(), 1);

    // It has its own history, apart from the invoice document and pickup notice.
    let history = repository::history(&pool, invoice).await.unwrap();
    assert!(history.iter().any(|h| h.kind == "invoice_collected"));
    let resend = service::resend(&state, draft.id, Uuid::new_v4(), "staff")
        .await
        .unwrap();
    assert_eq!(resend.kind, "invoice_collected");
}
