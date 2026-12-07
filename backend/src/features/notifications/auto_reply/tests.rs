use super::*;
use crate::{features::notifications::handlers, test_support};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use sqlx::PgPool;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};

#[derive(Clone, Default)]
struct Mock {
    messages: Arc<Mutex<Vec<Value>>>,
    response: Arc<AtomicUsize>,
}

async fn mock_server() -> (String, Mock) {
    let mock = Mock::default();
    let app = Router::new()
        .route(
            "/messages",
            post(
                |State(mock): State<Mock>, headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers["authorization"], "Bearer test-token");
                    mock.messages.lock().unwrap().push(body);
                    match mock.response.load(Ordering::SeqCst) {
                        1 => (
                            StatusCode::TOO_MANY_REQUESTS,
                            Json(json!({"error":{"message":"Rate limited"}})),
                        ),
                        2 => (StatusCode::OK, Json(json!({"messages":[]}))),
                        3 => (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({"error":{"message":"Something went wrong","code":131000}})),
                        ),
                        4 => (
                            StatusCode::BAD_REQUEST,
                            Json(json!({"error":{"message":"Invalid recipient","code":131026}})),
                        ),
                        _ => {
                            let count = mock.messages.lock().unwrap().len();
                            (
                                StatusCode::OK,
                                Json(json!({"messages":[{"id":format!("wamid.reply.{count}")}]})),
                            )
                        }
                    }
                },
            ),
        )
        .with_state(mock.clone());
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(socket, app).await.unwrap();
    });
    (url, mock)
}

fn input(enabled: bool) -> Update {
    serde_json::from_value(json!({
        "enabled": enabled,
        "message": "This number sends automated notifications. Please contact our shop at +97333112233.",
        "cooldownHours": 24,
        "maxPerMinute": 10,
        "button": null,
    }))
    .unwrap()
}

fn event(id: &str, from: &str) -> Value {
    json!({"object":"whatsapp_business_account", "entry":[{"changes":[{"field":"messages", "value":{
        "metadata":{"phone_number_id":"test-phone", "display_phone_number":"97333000000"},
        "messages":[{"id":id,"from":from,"timestamp":Utc::now().timestamp().to_string(),"type":"text","text":{"body":"Hello"}}]
    }}]}]})
}

async fn state(pool: &PgPool) -> (AppState, Mock) {
    let (url, mock) = mock_server().await;
    (
        test_support::state(pool.clone(), None, Some(url)).await,
        mock,
    )
}

async fn status(pool: &PgPool, id: &str) -> String {
    sqlx::query_scalar("SELECT status FROM whatsapp_auto_replies WHERE inbound_message_id=$1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test]
async fn disabled_by_default_and_enabling_does_not_replay_old_webhooks(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    assert!(!settings(&state).await.unwrap().enabled);
    let body = event("wamid.disabled", "97333112233");
    worker::receive_webhook(&state, &serde_json::to_vec(&body).unwrap())
        .await
        .unwrap();
    update(&state, input(true), "manager").await.unwrap();
    // A new envelope containing the same message still cannot replay it.
    let mut replay = body.clone();
    replay["entry"][0]["time"] = json!(123);
    worker::receive_webhook(&state, &serde_json::to_vec(&replay).unwrap())
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert!(mock.messages.lock().unwrap().is_empty());
    assert_eq!(status(&pool, "wamid.disabled").await, "suppressed");
}

#[sqlx::test]
async fn concurrent_messages_and_webhook_retries_send_only_one_reply_per_cooldown(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let a = event("wamid.first", "97333112233");
    let b = event("wamid.second", "97333112233");
    let (a, b) = tokio::join!(enqueue(&state, &a), enqueue(&state, &b));
    a.unwrap();
    b.unwrap();
    let (a, b) = tokio::join!(tick(&state), tick(&state));
    a.unwrap();
    b.unwrap();
    enqueue(&state, &event("wamid.third", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
    let message = mock.messages.lock().unwrap()[0].clone();
    assert_eq!(message["type"], "text");
    assert_eq!(message["to"], "97333112233");
    assert_eq!(message["text"]["body"], input(true).message);
    assert_eq!(message["text"]["preview_url"], false);
    // Cooldown expires, but replaying a handled message still cannot send again.
    sqlx::query("UPDATE whatsapp_auto_reply_contacts SET last_attempt_at=clock_timestamp()-interval '25 hours'").execute(&pool).await.unwrap();
    enqueue(&state, &event("wamid.first", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
    enqueue(&state, &event("wamid.fresh", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 2);
}

#[sqlx::test]
async fn global_limit_and_switch_off_apply_across_workers_and_cancel_pending_replies(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    let mut options = input(true);
    options.max_per_minute = 1;
    update(&state, options, "manager").await.unwrap();
    enqueue(&state, &event("wamid.a", "97333112233"))
        .await
        .unwrap();
    enqueue(&state, &event("wamid.b", "97333991122"))
        .await
        .unwrap();
    let (a, b) = tokio::join!(tick(&state), tick(&state));
    a.unwrap();
    b.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
    assert_eq!(status(&pool, "wamid.b").await, "queued");
    sqlx::query("UPDATE whatsapp_auto_replies SET attempted_at=clock_timestamp()-interval '61 seconds', dispatch_started_at=clock_timestamp()-interval '61 seconds' WHERE attempted_at IS NOT NULL").execute(&pool).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 2);
    enqueue(&state, &event("wamid.c", "97333223344"))
        .await
        .unwrap();
    update(&state, input(false), "manager").await.unwrap();
    assert_eq!(status(&pool, "wamid.c").await, "cancelled");
    update(&state, input(true), "manager").await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 2);
}

#[sqlx::test]
async fn ignores_foreign_numbers_reactions_echoes_system_stale_and_future_messages(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let base = event("wamid.ignored", "97333112233");
    for kind in ["reaction", "system", "unsupported"] {
        let mut body = base.clone();
        body["entry"][0]["changes"][0]["value"]["messages"][0]["type"] = json!(kind);
        enqueue(&state, &body).await.unwrap();
    }
    for field in ["smb_message_echoes", "history", "smb_app_state_sync"] {
        let mut body = base.clone();
        body["entry"][0]["changes"][0]["field"] = json!(field);
        enqueue(&state, &body).await.unwrap();
    }
    let mut body = base.clone();
    body["entry"][0]["changes"][0]["value"]["metadata"]["phone_number_id"] =
        json!("another-number");
    enqueue(&state, &body).await.unwrap();
    enqueue(&state, &event("wamid.self", "97333000000"))
        .await
        .unwrap();
    for delta in [-24, 1] {
        let mut body = base.clone();
        body["entry"][0]["changes"][0]["value"]["messages"][0]["timestamp"] = json!((Utc::now()
            + Duration::hours(delta))
        .timestamp()
        .to_string());
        enqueue(&state, &body).await.unwrap();
    }
    tick(&state).await.unwrap();
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM whatsapp_auto_replies")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    assert!(mock.messages.lock().unwrap().is_empty());
}

#[sqlx::test]
async fn username_only_customers_receive_replies_and_stale_queued_messages_expire(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let mut body = event("wamid.username", "");
    body["entry"][0]["changes"][0]["value"]["messages"][0]["from_user_id"] = json!("US.123456");
    enqueue(&state, &body).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap()[0]["recipient"], "US.123456");
    assert!(mock.messages.lock().unwrap()[0].get("to").is_none());
    enqueue(&state, &event("wamid.expired", "97333112233"))
        .await
        .unwrap();
    sqlx::query("UPDATE whatsapp_auto_replies SET received_at=clock_timestamp()-interval '24 hours' WHERE inbound_message_id='wamid.expired'").execute(&pool).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.expired").await, "cancelled");
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
}

#[sqlx::test]
async fn uncertain_and_rejected_submissions_keep_cooldown_and_are_never_retried(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    // No message ID: Meta may have sent it, so the cooldown stays.
    mock.response.store(2, Ordering::SeqCst);
    enqueue(&state, &event("wamid.unknown", "97333991122"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.unknown").await, "uncertain");
    enqueue(&state, &event("wamid.unknown.again", "97333991122"))
        .await
        .unwrap();
    assert_eq!(status(&pool, "wamid.unknown.again").await, "suppressed");
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
}

#[sqlx::test]
async fn a_rate_limited_reply_fails_once_and_releases_the_cooldown(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    mock.response.store(1, Ordering::SeqCst);
    enqueue(&state, &event("wamid.limited", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    tick(&state).await.unwrap();
    // Not resent automatically...
    assert_eq!(status(&pool, "wamid.limited").await, "failed");
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
    // ...but the customer's next message gets a reply.
    mock.response.store(0, Ordering::SeqCst);
    enqueue(&state, &event("wamid.limited.again", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.limited.again").await, "accepted");
}

#[sqlx::test]
async fn interrupted_claims_are_cancelled_before_dispatch_and_uncertain_after(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    for (id, from) in [
        ("wamid.crash", "97333223344"),
        ("wamid.crash-sent", "97333334455"),
    ] {
        enqueue(&state, &event(id, from)).await.unwrap();
        repository::claim(&pool, Some("test-phone"), true)
            .await
            .unwrap()
            .unwrap();
    }
    assert!(repository::mark_dispatch_started(&pool, "wamid.crash-sent")
        .await
        .unwrap());
    sqlx::query(
        "UPDATE whatsapp_auto_replies SET attempted_at=clock_timestamp()-interval '4 minutes'",
    )
    .execute(&pool)
    .await
    .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.crash").await, "cancelled");
    assert_eq!(status(&pool, "wamid.crash-sent").await, "uncertain");
    assert!(mock.messages.lock().unwrap().is_empty());
}

#[sqlx::test]
async fn webhooks_containing_nul_are_stored_and_still_reply(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let mut body = event("wamid.nul\u{0}id", "97333112233");
    body["entry"][0]["changes"][0]["value"]["messages"][0]["text"]["body"] = json!("hi\u{0}");
    // serde_json writes each NUL as a \u0000 escape, as Meta would.
    worker::receive_webhook(&state, &serde_json::to_vec(&body).unwrap())
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.nulid").await, "accepted");
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
}

#[sqlx::test]
async fn server_errors_and_rejections_keep_the_cooldown(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    for (response, id, from) in [
        (3, "wamid.server-error", "97333112233"),
        (4, "wamid.rejected", "97333991122"),
    ] {
        mock.response.store(response, Ordering::SeqCst);
        enqueue(&state, &event(id, from)).await.unwrap();
        tick(&state).await.unwrap();
        assert_eq!(status(&pool, id).await, "failed");
        let again = format!("{id}.again");
        enqueue(&state, &event(&again, from)).await.unwrap();
        assert_eq!(status(&pool, &again).await, "suppressed");
    }
    assert_eq!(mock.messages.lock().unwrap().len(), 2);
}

#[sqlx::test]
async fn invalid_signatures_cannot_queue_replies_and_delivery_statuses_do_not_reply(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let body = serde_json::to_vec(&event("wamid.signed", "97333112233")).unwrap();
    assert!(matches!(
        handlers::webhook(State(state.clone()), HeaderMap::new(), body.clone().into()).await,
        Err(AppError::Unauthorized(_))
    ));
    let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(b"test-webhook-secret").unwrap();
    use hmac::Mac;
    mac.update(&body);
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-hub-signature-256",
        format!("sha256={}", hex::encode(mac.finalize().into_bytes()))
            .parse()
            .unwrap(),
    );
    handlers::webhook(State(state.clone()), headers, body.into())
        .await
        .unwrap();
    tick(&state).await.unwrap();
    worker::receive_webhook(&state, &serde_json::to_vec(&json!({"entry":[{"changes":[{"field":"messages","value":{"statuses":[{"id":"wamid.reply.1","status":"delivered"}]}}]}]})).unwrap()).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
    let pending: i64 =
        sqlx::query_scalar("SELECT count(*) FROM whatsapp_webhook_events WHERE NOT processed")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(pending, 0);
}

#[sqlx::test]
async fn validates_settings_and_disabled_worker_does_not_cancel_or_send(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    let mut bad = input(true);
    bad.message = "  ".into();
    assert!(matches!(
        update(&state, bad, "manager").await,
        Err(AppError::BadRequest(_))
    ));
    let mut bad = input(true);
    bad.cooldown_hours = 0;
    assert!(matches!(
        update(&state, bad, "manager").await,
        Err(AppError::BadRequest(_))
    ));
    let mut bad = input(true);
    bad.max_per_minute = 61;
    assert!(matches!(
        update(&state, bad, "manager").await,
        Err(AppError::BadRequest(_))
    ));
    update(&state, input(true), "manager").await.unwrap();
    enqueue(&state, &event("wamid.global-off", "97333112233"))
        .await
        .unwrap();
    // A worker that cannot send must not claim or cancel another worker's queue.
    let claimed = repository::claim(&pool, Some("test-phone"), false)
        .await
        .unwrap();
    assert!(claimed.is_none());
    assert_eq!(status(&pool, "wamid.global-off").await, "queued");
    assert!(mock.messages.lock().unwrap().is_empty());
}

#[sqlx::test]
async fn link_buttons_round_trip_send_once_and_can_be_removed(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    let mut options = input(true);
    options.button = Some(LinkButton {
        label: "  Chat with us  ".into(),
        url: "  https://wa.me/97333112233  ".into(),
    });
    let saved = update(&state, options, "manager").await.unwrap();
    let json = serde_json::to_value(&saved).unwrap();
    assert_eq!(
        json["button"],
        json!({"label":"Chat with us", "url":"https://wa.me/97333112233"})
    );
    assert_eq!(
        settings(&state).await.unwrap().button.unwrap().label,
        "Chat with us"
    );
    let inbound = event("wamid.link", "97333112233");
    enqueue(&state, &inbound).await.unwrap();
    tick(&state).await.unwrap();
    enqueue(&state, &inbound).await.unwrap();
    enqueue(&state, &event("wamid.link.again", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    let messages = mock.messages.lock().unwrap().clone();
    assert_eq!(messages.len(), 1);
    assert_eq!(
        messages[0],
        json!({
            "messaging_product":"whatsapp", "to":"97333112233", "type":"interactive",
            "interactive":{
                "type":"cta_url", "body":{"text":input(true).message},
                "action":{"name":"cta_url", "parameters":{"display_text":"Chat with us","url":"https://wa.me/97333112233"}}
            }
        })
    );
    let saved = update(&state, input(true), "manager").await.unwrap();
    assert!(saved.button.is_none());
    enqueue(&state, &event("wamid.no-link", "97333991122"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap()[1]["type"], "text");
}

#[sqlx::test]
async fn rejects_invalid_button_labels_urls_and_oversized_interactive_messages(pool: PgPool) {
    let (state, _) = state(&pool).await;
    for url in [
        "javascript:alert(1)",
        "https:example.com",
        "https://",
        "https://user:pass@example.com",
        "https://example.com/a b",
        "file:///tmp/file",
    ] {
        let mut bad = input(false);
        bad.button = Some(LinkButton {
            label: "Help".into(),
            url: url.into(),
        });
        assert!(
            matches!(
                update(&state, bad, "manager").await,
                Err(AppError::BadRequest(_))
            ),
            "URL should be rejected: {url}"
        );
    }
    for label in [" ".to_string(), "x".repeat(21), "Help\nnow".into()] {
        let mut bad = input(false);
        bad.button = Some(LinkButton {
            label,
            url: "https://example.com".into(),
        });
        assert!(matches!(
            update(&state, bad, "manager").await,
            Err(AppError::BadRequest(_))
        ));
    }
    let mut bad = input(false);
    bad.message = "a".repeat(1025);
    bad.button = Some(LinkButton {
        label: "Website".into(),
        url: "https://example.com".into(),
    });
    assert!(matches!(
        update(&state, bad, "manager").await,
        Err(AppError::BadRequest(_))
    ));
    let mut plain = input(false);
    plain.message = "a".repeat(4096);
    assert!(update(&state, plain, "manager").await.is_ok());
}

#[sqlx::test]
async fn full_length_business_scoped_user_ids_receive_replies(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let bsuid = format!("US.{}", "a1".repeat(64));
    assert_eq!(bsuid.len(), 131);
    let mut body = event("wamid.long-bsuid", "");
    body["entry"][0]["changes"][0]["value"]["messages"][0]["from_user_id"] = json!(bsuid);
    enqueue(&state, &body).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap()[0]["recipient"], bsuid);
    let mut body = event("wamid.too-long-bsuid", "");
    body["entry"][0]["changes"][0]["value"]["messages"][0]["from_user_id"] =
        json!(format!("{bsuid}b"));
    enqueue(&state, &body).await.unwrap();
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM whatsapp_auto_replies WHERE inbound_message_id='wamid.too-long-bsuid'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test]
async fn cooldown_starts_when_submission_starts_not_at_claim(pool: PgPool) {
    let (state, _mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    enqueue(&state, &event("wamid.delayed", "97333112233"))
        .await
        .unwrap();
    let job = repository::claim(&pool, Some("test-phone"), true)
        .await
        .unwrap()
        .unwrap();
    let cooldowns: i64 = sqlx::query_scalar("SELECT count(*) FROM whatsapp_auto_reply_contacts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(cooldowns, 0);
    assert!(repository::mark_dispatch_started(&pool, &job.id)
        .await
        .unwrap());
    let (started, cooldown): (DateTime<Utc>, DateTime<Utc>) = sqlx::query_as(
        "SELECT r.dispatch_started_at, c.last_attempt_at FROM whatsapp_auto_replies r JOIN whatsapp_auto_reply_contacts c USING (phone_number_id, customer_key) WHERE r.inbound_message_id='wamid.delayed'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(started, cooldown);
    // A second start is fenced and does not move the cooldown.
    assert!(!repository::mark_dispatch_started(&pool, &job.id)
        .await
        .unwrap());
}

#[sqlx::test]
async fn each_worker_pass_sends_a_bounded_number_of_replies(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    let mut settings = input(true);
    settings.max_per_minute = 60;
    update(&state, settings, "manager").await.unwrap();
    for n in 0..(MAX_REPLIES_PER_PASS + 3) {
        enqueue(
            &state,
            &event(&format!("wamid.burst.{n}"), &format!("973331{n:05}")),
        )
        .await
        .unwrap();
    }
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), MAX_REPLIES_PER_PASS);
    tick(&state).await.unwrap();
    assert_eq!(
        mock.messages.lock().unwrap().len(),
        MAX_REPLIES_PER_PASS + 3
    );
}

#[sqlx::test]
async fn a_customer_seen_by_phone_and_by_user_id_shares_one_cooldown(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    // First message carries both identifiers; the reply records both keys.
    let mut body = event("wamid.both", "97333112233");
    body["entry"][0]["changes"][0]["value"]["messages"][0]["from_user_id"] = json!("BH.abc");
    enqueue(&state, &body).await.unwrap();
    tick(&state).await.unwrap();
    // Phone only, then user id only: both are the same person in cooldown.
    enqueue(&state, &event("wamid.phone-only", "97333112233"))
        .await
        .unwrap();
    let mut body = event("wamid.id-only", "");
    body["entry"][0]["changes"][0]["value"]["messages"][0]["from_user_id"] = json!("BH.abc");
    enqueue(&state, &body).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
    assert_eq!(status(&pool, "wamid.phone-only").await, "suppressed");
    assert_eq!(status(&pool, "wamid.id-only").await, "suppressed");

    // Phone-only first, then both: keyed on the phone, so still cooling down.
    enqueue(&state, &event("wamid.p1", "97333991122"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    let mut body = event("wamid.p2", "97333991122");
    body["entry"][0]["changes"][0]["value"]["messages"][0]["from_user_id"] = json!("BH.xyz");
    enqueue(&state, &body).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(mock.messages.lock().unwrap().len(), 2);
    assert_eq!(status(&pool, "wamid.p2").await, "suppressed");
}

#[sqlx::test]
async fn formatted_display_numbers_still_recognise_echoes(pool: PgPool) {
    let (state, _mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let mut body = event("wamid.echo", "97333112233");
    body["entry"][0]["changes"][0]["value"]["metadata"]["display_phone_number"] =
        json!("+973 3311-2233");
    enqueue(&state, &body).await.unwrap();
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM whatsapp_auto_replies WHERE inbound_message_id='wamid.echo'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test]
async fn crash_recovery_never_queues_under_settings_changed_after_receipt(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    // Stored while replies were off, with the receipt-path insert lost.
    let body = event("wamid.lost", "97333112233");
    crate::features::notifications::repository::store_webhook(&pool, "lost-hash", body.clone())
        .await
        .unwrap();
    update(&state, input(true), "manager").await.unwrap();
    // Any later webhook runs the stored-event fallback.
    worker::receive_webhook(
        &state,
        &serde_json::to_vec(&json!({"entry":[{"changes":[]}]})).unwrap(),
    )
    .await
    .unwrap();
    tick(&state).await.unwrap();
    assert!(mock.messages.lock().unwrap().is_empty());
    assert_eq!(status(&pool, "wamid.lost").await, "suppressed");
}

#[sqlx::test]
async fn a_cooling_down_candidate_does_not_stall_other_customers(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    enqueue(&state, &event("wamid.cool", "97333112233"))
        .await
        .unwrap();
    enqueue(&state, &event("wamid.other", "97333991122"))
        .await
        .unwrap();
    // The oldest waiting customer enters cooldown before their reply goes out.
    sqlx::query("INSERT INTO whatsapp_auto_reply_contacts VALUES('test-phone','97333112233',clock_timestamp())")
        .execute(&pool)
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.cool").await, "suppressed");
    assert_eq!(status(&pool, "wamid.other").await, "accepted");
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
}

#[sqlx::test]
async fn an_unreachable_graph_api_fails_the_reply_and_releases_the_cooldown(pool: PgPool) {
    // Nothing listens on port 1, so the connection is refused before sending.
    let state = test_support::state(pool.clone(), None, Some("http://127.0.0.1:1".into())).await;
    update(&state, input(true), "manager").await.unwrap();
    enqueue(&state, &event("wamid.refused", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.refused").await, "failed");
    let cooldowns: i64 = sqlx::query_scalar("SELECT count(*) FROM whatsapp_auto_reply_contacts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(cooldowns, 0);
    // The customer's next message can still get a reply.
    enqueue(&state, &event("wamid.refused.again", "97333112233"))
        .await
        .unwrap();
    assert_eq!(status(&pool, "wamid.refused.again").await, "queued");
}

#[sqlx::test]
async fn enabled_replies_stay_editable_while_delivery_is_unavailable(pool: PgPool) {
    let (state, _mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    let offline = test_support::state_with(pool.clone(), None, None, |config| {
        config.notifications.enabled = false;
    })
    .await;
    let mut edit = input(true);
    edit.message = "Please call our shop on +97333112233.".into();
    let saved = update(&offline, edit, "manager").await.unwrap();
    assert!(saved.enabled);
    assert_eq!(saved.message, "Please call our shop on +97333112233.");
    // Switching them on from off still needs working delivery.
    update(&state, input(false), "manager").await.unwrap();
    assert!(matches!(
        update(&offline, input(true), "manager").await,
        Err(AppError::Unavailable(_))
    ));
}

#[sqlx::test]
async fn length_and_empty_message_errors_say_what_is_wrong(pool: PgPool) {
    let (state, _mock) = state(&pool).await;
    let mut long = input(false);
    long.message = "a".repeat(4097);
    let Err(AppError::BadRequest(message)) = update(&state, long, "manager").await else {
        panic!("expected a validation error");
    };
    assert!(!message.contains("enabling"), "{message}");
    let mut empty = input(true);
    empty.message = String::new();
    let Err(AppError::BadRequest(message)) = update(&state, empty, "manager").await else {
        panic!("expected a validation error");
    };
    assert!(message.contains("enabling"), "{message}");
}

#[sqlx::test]
async fn one_failing_message_does_not_stop_the_rest_of_a_webhook(pool: PgPool) {
    let (state, _mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    // The first message violates a column check, the second is fine.
    let mut body = event("wamid.bad", "97333112233");
    let mut good = body["entry"][0]["changes"][0]["value"]["messages"][0].clone();
    good["id"] = json!("wamid.good");
    good["from"] = json!("97333991122");
    body["entry"][0]["changes"][0]["value"]["messages"]
        .as_array_mut()
        .unwrap()
        .push(good);
    sqlx::query("ALTER TABLE whatsapp_auto_replies ADD CONSTRAINT test_reject CHECK (inbound_message_id <> 'wamid.bad')")
        .execute(&pool)
        .await
        .unwrap();
    // The error is still reported (so Meta retries), but only after every
    // other message has been tried.
    assert!(enqueue(&state, &body).await.is_err());
    assert_eq!(status(&pool, "wamid.good").await, "queued");
}

#[sqlx::test]
async fn a_failed_receipt_insert_is_not_acknowledged_so_meta_retries(pool: PgPool) {
    let (state, mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    sqlx::query("ALTER TABLE whatsapp_auto_replies ADD CONSTRAINT test_reject CHECK (inbound_message_id <> 'wamid.retry')")
        .execute(&pool)
        .await
        .unwrap();
    let body = serde_json::to_vec(&event("wamid.retry", "97333112233")).unwrap();
    assert!(worker::receive_webhook(&state, &body).await.is_err());
    let stored: i64 = sqlx::query_scalar("SELECT count(*) FROM whatsapp_webhook_events")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, 0);
    // The database recovers and Meta retries the same webhook.
    sqlx::query("ALTER TABLE whatsapp_auto_replies DROP CONSTRAINT test_reject")
        .execute(&pool)
        .await
        .unwrap();
    worker::receive_webhook(&state, &body).await.unwrap();
    tick(&state).await.unwrap();
    assert_eq!(status(&pool, "wamid.retry").await, "accepted");
    assert_eq!(mock.messages.lock().unwrap().len(), 1);
}

#[sqlx::test]
async fn turning_off_cancels_a_claimed_reply_that_has_not_started(pool: PgPool) {
    let (state, _mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    enqueue(&state, &event("wamid.claimed", "97333112233"))
        .await
        .unwrap();
    let job = repository::claim(&pool, Some("test-phone"), true)
        .await
        .unwrap()
        .unwrap();
    disable(&state, "manager").await.unwrap();
    assert!(!repository::mark_dispatch_started(&pool, &job.id)
        .await
        .unwrap());
    assert_eq!(status(&pool, "wamid.claimed").await, "cancelled");
}

#[sqlx::test]
async fn meta_delivery_statuses_are_recorded_on_automatic_replies(pool: PgPool) {
    let (state, _mock) = state(&pool).await;
    update(&state, input(true), "manager").await.unwrap();
    enqueue(&state, &event("wamid.tracked", "97333112233"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    let status_event = |status: &str| {
        serde_json::to_vec(&json!({"entry":[{"changes":[{"field":"messages","value":{
            "statuses":[{"id":"wamid.reply.1","status":status,"errors":[{"code":131026}]}]
        }}]}]}))
        .unwrap()
    };
    worker::receive_webhook(&state, &status_event("delivered"))
        .await
        .unwrap();
    assert_eq!(status(&pool, "wamid.tracked").await, "delivered");
    worker::receive_webhook(&state, &status_event("failed"))
        .await
        .unwrap();
    // A late failure never downgrades a confirmed delivery.
    assert_eq!(status(&pool, "wamid.tracked").await, "delivered");

    enqueue(&state, &event("wamid.undeliverable", "97333991122"))
        .await
        .unwrap();
    tick(&state).await.unwrap();
    let failed = serde_json::to_vec(&json!({"entry":[{"changes":[{"field":"messages","value":{
        "statuses":[{"id":"wamid.reply.2","status":"failed","errors":[{"code":131026}]}]
    }}]}]}))
    .unwrap();
    worker::receive_webhook(&state, &failed).await.unwrap();
    assert_eq!(status(&pool, "wamid.undeliverable").await, "failed");
}
