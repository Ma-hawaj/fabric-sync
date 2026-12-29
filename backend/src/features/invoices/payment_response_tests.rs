use super::{
    service,
    types::{PaymentType, RecordPaymentInput},
};
use crate::{error::AppError, test_support};
use sqlx::PgPool;
use uuid::Uuid;

#[sqlx::test]
async fn record_payment_returns_exact_stored_cents(db: PgPool) {
    let (invoice_id, _, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;

    for (submitted, stored, total_paid, remaining) in [
        (0.1, 0.1, 0.1, 99.9),
        (0.2, 0.2, 0.3, 99.7),
        (0.005, 0.01, 0.31, 99.69),
    ] {
        let result = service::record_payment(
            &state,
            invoice_id,
            RecordPaymentInput {
                branch_id: None,
                request_id: Uuid::new_v4(),
                amount: submitted,
                payment_type: PaymentType::Cash,
                order_id: None,
            },
            "staff",
        )
        .await
        .unwrap();

        let ledger_total: f64 = sqlx::query_scalar(
            "SELECT SUM(amount)::float8 FROM invoice_payments WHERE invoice_id=$1",
        )
        .bind(invoice_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(result.payment.amount, stored);
        assert_eq!(result.summary.amount_paid, total_paid);
        assert_eq!(result.summary.amount_paid, ledger_total);
        assert_eq!(result.summary.balance_due, remaining);
        assert_eq!(result.summary.payment_status, "partial");
    }
}

#[sqlx::test]
async fn collect_invoice_returns_exact_stored_cents(db: PgPool) {
    let (invoice_id, _, _, _) = test_support::invoice(&db, 1, false).await;
    sqlx::query("UPDATE invoices SET total_price=0.3 WHERE id=$1")
        .bind(invoice_id)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE orders SET price=0.3 WHERE invoice_id=$1")
        .bind(invoice_id)
        .execute(&db)
        .await
        .unwrap();
    let state = test_support::state(db.clone(), None, None).await;
    service::record_payment(
        &state,
        invoice_id,
        RecordPaymentInput {
            branch_id: None,
            request_id: Uuid::new_v4(),
            amount: 0.1,
            payment_type: PaymentType::Cash,
            order_id: None,
        },
        "staff",
    )
    .await
    .unwrap();

    let result = service::collect_invoice(
        &state,
        invoice_id,
        &test_support::paid(&[(0.2, PaymentType::Card)]),
        None,
        "staff",
    )
    .await
    .unwrap();
    let detail = service::get_invoice(&state, invoice_id).await.unwrap();
    assert_eq!(result.amount_paid, 0.3);
    assert_eq!(result.amount_paid, detail.totals.amount_paid);
    assert_eq!(result.balance_due, 0.0);
    assert_eq!(result.payment_status, "paid");
    assert!(result.collected);
    assert_eq!(detail.totals.total, 0.3);
    assert_eq!(detail.payments.len(), 2);
    assert_eq!(detail.payments[1].amount, 0.2);
}

#[sqlx::test]
async fn collecting_an_invoice_can_split_the_balance_over_methods(db: PgPool) {
    let (invoice_id, _, _, _) = test_support::invoice(&db, 2, false).await;
    let state = test_support::state(db.clone(), None, None).await;

    // Short, over, no payment at all, and a part the ledger can't store exactly.
    for payments in [
        vec![(100.0, PaymentType::Cash), (99.99, PaymentType::Card)],
        vec![(100.0, PaymentType::Cash), (100.01, PaymentType::Card)],
        vec![],
        vec![(200.0, PaymentType::Cash), (0.0, PaymentType::Card)],
        vec![(99.995, PaymentType::Cash), (100.005, PaymentType::Card)],
    ] {
        let refused = service::collect_invoice(
            &state,
            invoice_id,
            &test_support::paid(&payments),
            None,
            "staff",
        )
        .await;
        assert!(matches!(refused, Err(AppError::BadRequest(_))));
    }
    let untouched = service::get_invoice(&state, invoice_id).await.unwrap();
    assert!(untouched.payments.is_empty());

    let split = test_support::paid(&[
        (80.0, PaymentType::Cash),
        (70.5, PaymentType::Benefit),
        (49.5, PaymentType::Card),
    ]);
    let result = service::collect_invoice(&state, invoice_id, &split, None, "staff")
        .await
        .unwrap();
    assert_eq!(result.amount_paid, 200.0);
    assert_eq!(result.payment_status, "paid");
    assert_eq!(result.payment_method.as_deref(), Some("card"));
    let detail = service::get_invoice(&state, invoice_id).await.unwrap();
    assert_eq!(detail.payments.len(), 3);

    // A retry can't charge again, and a settled invoice takes no money.
    assert!(
        service::collect_invoice(&state, invoice_id, &split, None, "staff")
            .await
            .is_err()
    );
    service::collect_invoice(&state, invoice_id, &[], None, "staff")
        .await
        .unwrap();
}
