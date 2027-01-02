use super::{
    history::InvoiceHistoryEntry,
    service,
    types::{CorrectPaymentInput, PaymentType, RecordPaymentInput, RemovePaymentInput},
};
use crate::{error::AppError, test_support};
use sqlx::PgPool;
use uuid::Uuid;

async fn pay(state: &crate::state::AppState, invoice: Uuid, amount: f64, request: Uuid) -> Uuid {
    service::record_payment(
        state,
        invoice,
        RecordPaymentInput {
            branch_id: None,
            request_id: request,
            amount,
            payment_type: PaymentType::Cash,
            order_id: None,
        },
        "till",
    )
    .await
    .unwrap()
    .payment
    .id
}

fn correction(amount: Option<f64>, payment_type: Option<PaymentType>) -> CorrectPaymentInput {
    CorrectPaymentInput {
        branch_id: None,
        amount,
        payment_type,
        reason: "Entered the wrong amount".into(),
    }
}

#[sqlx::test]
async fn correcting_a_payment_updates_the_balance_and_keeps_an_audit_row(db: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    let payment = pay(&state, invoice, 50.0, Uuid::new_v4()).await;

    let result = service::correct_payment(
        &state,
        invoice,
        payment,
        correction(Some(40.0), Some(PaymentType::Card)),
        "manager",
    )
    .await
    .unwrap();
    let corrected = result.payment.unwrap();
    assert_eq!(corrected.amount, 40.0);
    assert_eq!(corrected.payment_type.as_deref(), Some("card"));
    // Who took the money and when are not part of the correction.
    assert_eq!(corrected.recorded_by.as_deref(), Some("till"));
    assert_eq!(result.summary.amount_paid, 40.0);
    assert_eq!(result.summary.balance_due, 60.0);

    let history = service::invoice_history(&state, invoice).await.unwrap();
    assert!(history.iter().any(|entry| matches!(
        entry,
        InvoiceHistoryEntry::Correction {
            action, actor, amount_before, amount_after: Some(after),
            payment_type_before: Some(before_type), payment_type_after: Some(after_type), ..
        } if action == "edited" && actor == "manager" && *amount_before == 50.0
            && *after == 40.0 && before_type == "cash" && after_type == "card"
    )));
}

#[sqlx::test]
async fn a_correction_cannot_overpay_the_invoice(db: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    let payment = pay(&state, invoice, 50.0, Uuid::new_v4()).await;

    let result = service::correct_payment(
        &state,
        invoice,
        payment,
        correction(Some(150.0), None),
        "manager",
    )
    .await;
    assert!(matches!(result, Err(AppError::BadRequest(m)) if m.contains("more than")));
    let paid: f64 = sqlx::query_scalar("SELECT amount::float8 FROM invoice_payments WHERE id=$1")
        .bind(payment)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(paid, 50.0);
    let audits: i64 = sqlx::query_scalar("SELECT count(*) FROM invoice_payment_corrections")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(audits, 0);
}

#[sqlx::test]
async fn a_correction_needs_a_reason_and_a_change(db: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    let payment = pay(&state, invoice, 50.0, Uuid::new_v4()).await;

    let no_reason = service::correct_payment(
        &state,
        invoice,
        payment,
        CorrectPaymentInput {
            branch_id: None,
            amount: Some(40.0),
            payment_type: None,
            reason: "   ".into(),
        },
        "manager",
    )
    .await;
    assert!(matches!(no_reason, Err(AppError::BadRequest(m)) if m.contains("reason")));

    let unchanged = service::correct_payment(
        &state,
        invoice,
        payment,
        correction(Some(50.0), Some(PaymentType::Cash)),
        "manager",
    )
    .await;
    assert!(matches!(unchanged, Err(AppError::BadRequest(m)) if m.contains("does not change")));

    let zero = service::correct_payment(
        &state,
        invoice,
        payment,
        correction(Some(0.0), None),
        "manager",
    )
    .await;
    assert!(matches!(zero, Err(AppError::BadRequest(m)) if m.contains("greater than zero")));
}

#[sqlx::test]
async fn an_unknown_payment_is_not_found(db: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    pay(&state, invoice, 50.0, Uuid::new_v4()).await;

    let result = service::correct_payment(
        &state,
        invoice,
        Uuid::new_v4(),
        correction(Some(40.0), None),
        "manager",
    )
    .await;
    assert!(matches!(result, Err(AppError::NotFound(_))));
}

#[sqlx::test]
async fn removing_a_payment_restores_the_balance_and_blocks_a_replay(db: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    let request = Uuid::new_v4();
    let payment = pay(&state, invoice, 30.0, request).await;

    let result = service::remove_payment(
        &state,
        invoice,
        payment,
        RemovePaymentInput {
            reason: "Duplicate entry".into(),
        },
        "manager",
    )
    .await
    .unwrap();
    assert!(result.payment.is_none());
    assert_eq!(result.summary.amount_paid, 0.0);
    assert_eq!(result.summary.payment_status, "unpaid");

    // A late retry of the original request must not bring the payment back.
    let replay = service::record_payment(
        &state,
        invoice,
        RecordPaymentInput {
            branch_id: None,
            request_id: request,
            amount: 30.0,
            payment_type: PaymentType::Cash,
            order_id: None,
        },
        "till",
    )
    .await;
    assert!(matches!(replay, Err(AppError::Conflict(_))));

    let history = service::invoice_history(&state, invoice).await.unwrap();
    assert!(history.iter().any(|entry| matches!(
        entry,
        InvoiceHistoryEntry::Correction { action, reason, amount_after: None, .. }
            if action == "removed" && reason == "Duplicate entry"
    )));
}

#[sqlx::test]
async fn payments_on_an_invoice_with_refunds_cannot_be_changed(db: PgPool) {
    let (invoice, _, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    let payment = pay(&state, invoice, 50.0, Uuid::new_v4()).await;
    sqlx::query(
        "INSERT INTO invoice_refunds(invoice_id,request_id,request_hash,reason,amount,payment_type,created_by)
         VALUES($1,$2,$3,'Overpaid',5,'cash','manager')",
    )
    .bind(invoice)
    .bind(Uuid::new_v4())
    .bind(vec![0u8; 32])
    .execute(&db)
    .await
    .unwrap();

    let result = service::correct_payment(
        &state,
        invoice,
        payment,
        correction(Some(40.0), None),
        "manager",
    )
    .await;
    assert!(matches!(result, Err(AppError::BadRequest(m)) if m.contains("returns or refunds")));
}
