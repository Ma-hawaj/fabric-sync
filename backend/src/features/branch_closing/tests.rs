use chrono::{Duration, NaiveDate, Utc};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use super::{service, types::*};
use crate::{
    error::AppError,
    features::{
        invoices::{service as invoices, types::PaymentType},
        orders::service as orders,
        returns::service as returns,
    },
    state::AppState,
    test_support,
};

struct Shop {
    state: AppState,
    db: PgPool,
    /// Issues the invoice.
    home: Uuid,
    /// Another branch the customer can walk into.
    other: Uuid,
    invoice: Uuid,
    order: Uuid,
}

/// One unpaid invoice of BHD 100 at `home`.
async fn shop(db: PgPool) -> Shop {
    let (invoice, orders, home, _) = test_support::invoice(&db, 1, false).await;
    let other = sqlx::query_scalar("INSERT INTO branch(name) VALUES('Other') RETURNING id")
        .fetch_one(&db)
        .await
        .unwrap();
    Shop {
        state: test_support::state(db.clone(), None, None).await,
        db,
        home,
        other,
        invoice,
        order: orders[0],
    }
}

impl Shop {
    fn today(&self) -> NaiveDate {
        Utc::now()
            .with_timezone(&self.state.timezone().unwrap())
            .date_naive()
    }

    fn yesterday(&self) -> NaiveDate {
        self.today().pred_opt().unwrap()
    }

    async fn open(&self, branch: Uuid, date: NaiveDate, amount: f64) -> Result<(), AppError> {
        self.open_noting(branch, date, amount, "").await
    }

    async fn open_noting(
        &self,
        branch: Uuid,
        date: NaiveDate,
        amount: f64,
        notes: &str,
    ) -> Result<(), AppError> {
        let input = json!({"branchId": branch, "date": date, "amount": amount, "notes": notes});
        service::save_opening(&self.state, serde_json::from_value(input).unwrap(), "till").await
    }

    async fn pay(&self, amount: f64, method: &str, branch: Option<Uuid>) -> Result<Uuid, AppError> {
        let input = json!({"requestId": Uuid::new_v4(), "amount": amount,
            "paymentType": method, "branchId": branch});
        invoices::record_payment(
            &self.state,
            self.invoice,
            serde_json::from_value(input).unwrap(),
            "till",
        )
        .await
        .map(|recorded| recorded.payment.id)
    }

    async fn report(&self, branch: Uuid, date: NaiveDate) -> Report {
        service::report(&self.state, branch, Some(date))
            .await
            .unwrap()
    }

    fn close_input(report: &Report, cash: f64, notes: &str) -> CloseDayInput {
        serde_json::from_value(json!({
            "branchId": report.branch_id, "date": report.date, "fingerprint": report.fingerprint,
            "counts": {"cashAdded": 0, "cashRemoved": 0, "actualCash": cash,
                "actualBenefit": 0, "actualCard": 0, "notes": notes}
        }))
        .unwrap()
    }

    async fn close(
        &self,
        branch: Uuid,
        date: NaiveDate,
        cash: f64,
        notes: &str,
    ) -> Result<(), AppError> {
        let report = self.report(branch, date).await;
        service::close_day(&self.state, Self::close_input(&report, cash, notes), "till").await
    }

    async fn spend(&self, branch: Uuid, amount: f64, method: &str) -> Result<Uuid, AppError> {
        let request_id = Uuid::new_v4();
        let input = json!({"requestId": request_id, "branchId": branch, "date": self.today(),
            "amount": amount, "paymentType": method, "reason": "Delivery"});
        service::record_expense(&self.state, serde_json::from_value(input).unwrap(), "till")
            .await?;
        Ok(
            sqlx::query_scalar("SELECT id FROM branch_expenses WHERE request_id=$1")
                .bind(request_id)
                .fetch_one(&self.db)
                .await
                .unwrap(),
        )
    }
}

fn tender<'a>(report: &'a Report, method: &str) -> &'a Tender {
    report
        .figures
        .tenders
        .iter()
        .find(|tender| tender.method == method)
        .unwrap()
}

fn message(result: Result<impl std::fmt::Debug, AppError>) -> String {
    match result.unwrap_err() {
        AppError::Conflict(message) | AppError::BadRequest(message) => message,
        other => panic!("unexpected error {other:?}"),
    }
}

#[sqlx::test]
async fn money_counts_at_the_branch_that_took_it(db: PgPool) {
    let shop = shop(db).await;
    shop.pay(20.0, "cash", None).await.unwrap();
    shop.pay(30.0, "cash", Some(shop.other)).await.unwrap();

    let home = shop.report(shop.home, shop.today()).await;
    let other = shop.report(shop.other, shop.today()).await;
    assert_eq!(tender(&home, "cash").net, 20.0);
    assert_eq!(tender(&other, "cash").net, 30.0);
    // The sale itself stays with the branch that issued it.
    assert_eq!(home.figures.summary.invoice_total, 100.0);
    assert_eq!(other.figures.summary.invoice_count, 0);

    // Moving the invoice to another branch leaves the money where it was.
    sqlx::query("UPDATE invoices SET issuing_branch_id=$2 WHERE id=$1")
        .bind(shop.invoice)
        .bind(shop.other)
        .execute(&shop.db)
        .await
        .unwrap();
    let home = shop.report(shop.home, shop.today()).await;
    assert_eq!(tender(&home, "cash").net, 20.0);
    assert_eq!(home.figures.summary.invoice_count, 0);
}

#[sqlx::test]
async fn collections_and_refunds_count_where_they_are_handled(db: PgPool) {
    let shop = shop(db).await;
    orders::collect_order(
        &shop.state,
        shop.order,
        &test_support::paid(&[(60.0, PaymentType::Cash), (40.0, PaymentType::Card)]),
        Some(shop.other),
        "till",
    )
    .await
    .unwrap();
    let refund = json!({"requestId": Uuid::new_v4(), "reason": "Too small",
        "lines": [{"lineId": shop.order, "quantity": 1, "restock": false}],
        "refund": {"timing": "now", "payments": [{"amount": 60, "paymentType": "cash"}, {"amount": 40, "paymentType": "card"}]},
        "branchId": shop.home});
    returns::create_return(
        &shop.state,
        shop.invoice,
        serde_json::from_value(refund).unwrap(),
        "till",
    )
    .await
    .unwrap();

    let other = shop.report(shop.other, shop.today()).await;
    // Every method of a split pickup goes through the same branch.
    assert_eq!(tender(&other, "cash").net, 60.0);
    assert_eq!(tender(&other, "card").net, 40.0);
    let home = shop.report(shop.home, shop.today()).await;
    assert_eq!(tender(&home, "cash").refunds, 60.0);
    assert_eq!(tender(&home, "cash").net, -60.0);
    assert_eq!(home.figures.summary.credits, 100.0);
}

#[sqlx::test]
async fn repair_payments_are_reported_apart_from_sales(db: PgPool) {
    let shop = shop(db).await;
    test_support::collect(&shop.db, shop.order).await;
    let repair =
        test_support::repair(&shop.db, shop.order, "Shorten sleeve", 15.0, "completed").await;
    orders::receive_repair(
        &shop.state,
        shop.order,
        repair,
        &test_support::paid(&[(15.0, PaymentType::Card)]),
        Some(shop.other),
        "till",
    )
    .await
    .unwrap();
    let report = shop.report(shop.other, shop.today()).await;
    assert_eq!(tender(&report, "card").repair_payments, 15.0);
    assert_eq!(tender(&report, "card").invoice_payments, 0.0);
    assert_eq!(report.figures.activity[0].invoice_kind, "repair");
}

#[sqlx::test]
async fn a_payment_cannot_name_a_branch_that_does_not_serve_customers(db: PgPool) {
    let shop = shop(db).await;
    sqlx::query("UPDATE branch SET is_active=false WHERE id=$1")
        .bind(shop.other)
        .execute(&shop.db)
        .await
        .unwrap();
    let error = message(shop.pay(5.0, "cash", Some(shop.other)).await);
    assert!(error.contains("active branch"), "{error}");
}

#[sqlx::test]
async fn expected_cash_counts_the_opening_receipts_expenses_and_movements(db: PgPool) {
    let shop = shop(db).await;
    let (home, today) = (shop.home, shop.today());
    shop.open(home, today, 50.0).await.unwrap();
    shop.pay(20.0, "cash", None).await.unwrap();
    shop.pay(10.0, "coupon", None).await.unwrap();
    shop.pay(5.0, "card", None).await.unwrap();
    shop.spend(home, 2.5, "cash").await.unwrap();
    // Paid from the account, so the drawer and the card total are untouched.
    shop.spend(home, 4.0, "card").await.unwrap();
    let voided = shop.spend(home, 9.0, "cash").await.unwrap();
    service::void_expense(&shop.state, voided, "Entered twice", "manager")
        .await
        .unwrap();

    let report = shop.report(home, today).await;
    let mut input = Shop::close_input(&report, 37.5, "");
    input.counts.cash_removed = 30.0;
    input.counts.removal_reference = "Slip 12".into();
    input.counts.actual_card = 5.0;
    service::close_day(&shop.state, input, "till")
        .await
        .unwrap();

    let closing = shop.report(home, today).await.closure.unwrap();
    assert!(closing.comparison.matched, "a coupon needs no count");
    assert_eq!(closing.comparison.lines[0].expected, 37.5);
    assert_eq!(closing.counts.removal_reference, "Slip 12");
    assert!(!closing.late);
}

#[sqlx::test]
async fn a_difference_must_be_explained(db: PgPool) {
    let shop = shop(db).await;
    let (home, today) = (shop.home, shop.today());
    let error = message(shop.close(home, today, 0.0, "").await);
    assert!(error.contains("opening cash"), "{error}");
    shop.open(home, today, 50.0).await.unwrap();
    let error = message(shop.close(home, today, 49.75, "").await);
    assert!(error.contains("Explain the difference"), "{error}");
    shop.close(home, today, 49.75, "Short change")
        .await
        .unwrap();
    let closing = shop.report(home, today).await.closure.unwrap();
    assert!(!closing.comparison.matched);
    assert_eq!(closing.comparison.lines[0].difference, -0.25);
}

#[sqlx::test]
async fn a_closing_cannot_freeze_figures_nobody_saw(db: PgPool) {
    let shop = shop(db).await;
    let (home, today) = (shop.home, shop.today());
    shop.open(home, today, 0.0).await.unwrap();
    let seen = shop.report(home, today).await;
    shop.pay(20.0, "cash", None).await.unwrap();
    let error =
        message(service::close_day(&shop.state, Shop::close_input(&seen, 20.0, ""), "till").await);
    assert!(error.contains("since this page loaded"), "{error}");
}

#[sqlx::test]
async fn a_closed_day_refuses_money_until_reopened(db: PgPool) {
    let shop = shop(db).await;
    let (home, today) = (shop.home, shop.today());
    shop.open(home, today, 10.0).await.unwrap();
    shop.close(home, today, 10.0, "").await.unwrap();

    let error = message(shop.pay(5.0, "cash", None).await);
    assert!(error.contains("closed for today"), "{error}");
    assert!(message(shop.spend(home, 1.0, "cash").await).contains("already closed"));
    assert!(message(shop.close(home, today, 10.0, "").await).contains("already closed"));
    // The other branch is still trading.
    shop.pay(5.0, "cash", Some(shop.other)).await.unwrap();

    let id = shop.report(home, today).await.closure.unwrap().id;
    let blank = service::reopen_day(&shop.state, id, "  ", "manager").await;
    assert!(message(blank).contains("reason"));
    service::reopen_day(&shop.state, id, "Closed too early", "manager")
        .await
        .unwrap();
    shop.pay(5.0, "cash", None).await.unwrap();
    shop.close(home, today, 15.0, "").await.unwrap();

    let report = shop.report(home, today).await;
    assert!(report.closure.unwrap().comparison.matched);
    assert_eq!(report.reopened.len(), 1);
    assert_eq!(report.reopened[0].counts.actual_cash, 10.0);
    assert_eq!(
        report.reopened[0].reopen_reason.as_deref(),
        Some("Closed too early")
    );
}

#[sqlx::test]
async fn later_corrections_are_shown_beside_the_frozen_figures(db: PgPool) {
    let shop = shop(db).await;
    let (home, today) = (shop.home, shop.today());
    shop.open(home, today, 0.0).await.unwrap();
    let payment = shop.pay(20.0, "cash", None).await.unwrap();
    shop.close(home, today, 15.0, "Five short").await.unwrap();
    assert!(shop.report(home, today).await.later_changes.is_empty());

    // The manager finds the payment was really 15.
    let fix = json!({"amount": 15, "reason": "Typed 20"});
    invoices::correct_payment(
        &shop.state,
        shop.invoice,
        payment,
        serde_json::from_value(fix).unwrap(),
        "manager",
    )
    .await
    .unwrap();

    let report = shop.report(home, today).await;
    assert_eq!(tender(&report, "cash").net, 20.0, "the closing is frozen");
    assert_eq!(report.later_changes.len(), 1);
    let change = &report.later_changes[0];
    assert_eq!(change.before.as_ref().unwrap().amount, 20.0);
    assert_eq!(change.after.as_ref().unwrap().amount, 15.0);
    assert!(report.revised_comparison.unwrap().matched);
}

#[sqlx::test]
async fn a_manager_can_correct_which_branch_took_a_payment(db: PgPool) {
    let shop = shop(db).await;
    let payment = shop.pay(20.0, "cash", None).await.unwrap();
    let fix = json!({"branchId": shop.other, "reason": "Paid at Other"});
    let corrected = invoices::correct_payment(
        &shop.state,
        shop.invoice,
        payment,
        serde_json::from_value(fix).unwrap(),
        "manager",
    )
    .await
    .unwrap();
    assert_eq!(
        corrected.payment.unwrap().branch_name.as_deref(),
        Some("Other")
    );
    let other = shop.report(shop.other, shop.today()).await;
    assert_eq!(tender(&other, "cash").net, 20.0);
    let history = serde_json::to_value(
        invoices::invoice_history(&shop.state, shop.invoice)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(
        history
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["branchAfter"] == "Other"),
        "{history}"
    );
}

#[sqlx::test]
async fn an_opening_is_checked_against_the_last_closing(db: PgPool) {
    let shop = shop(db).await;
    let (home, today, yesterday) = (shop.home, shop.today(), shop.yesterday());
    shop.open(home, yesterday, 40.0).await.unwrap();
    // Uncounted, yesterday says nothing about what the drawer should hold.
    assert_eq!(shop.report(home, today).await.figures.carried_cash, None);
    assert_eq!(
        shop.report(home, today).await.unclosed_dates,
        vec![yesterday]
    );
    let error = message(shop.close(home, yesterday, 40.0, "").await);
    assert!(error.contains("closed late"), "{error}");
    shop.close(home, yesterday, 40.0, "Forgot last night")
        .await
        .unwrap();

    let error = message(shop.open(home, today, 35.0).await);
    assert!(error.contains("BHD 40.000"), "{error}");
    shop.open_noting(home, today, 35.0, "Five to the driver")
        .await
        .unwrap();
    let report = shop.report(home, today).await;
    assert_eq!(report.figures.carried_cash.unwrap().amount, 40.0);
    assert!(report.unclosed_dates.is_empty());
    assert!(shop.report(home, yesterday).await.closure.unwrap().late);
}

#[sqlx::test]
async fn an_opening_correction_replaces_the_amount_and_keeps_the_original(db: PgPool) {
    let shop = shop(db).await;
    let (home, today) = (shop.home, shop.today());
    shop.open(home, today, 50.0).await.unwrap();
    assert!(message(shop.open(home, today, 60.0).await).contains("already saved"));
    let first = shop.report(home, today).await.figures.opening.unwrap();
    let fix = || serde_json::from_value(json!({"amount": 55, "notes": "Miscounted"})).unwrap();
    service::correct_opening(&shop.state, first.id, fix(), "manager")
        .await
        .unwrap();
    let now = shop.report(home, today).await.figures.opening.unwrap();
    assert_eq!((now.amount, now.supersedes_id), (55.0, Some(first.id)));
    let stale = service::correct_opening(&shop.state, first.id, fix(), "manager").await;
    assert!(message(stale).contains("corrected meanwhile"));
}

#[sqlx::test]
async fn an_opening_is_only_required_where_a_manager_asks_for_it(db: PgPool) {
    let shop = shop(db).await;
    shop.pay(5.0, "cash", None).await.unwrap();
    let on = json!({"branchId": shop.home, "requireOpening": true});
    service::update_settings(&shop.state, serde_json::from_value(on).unwrap())
        .await
        .unwrap();
    assert!(message(shop.pay(5.0, "cash", None).await).contains("opening cash"));
    shop.pay(5.0, "cash", Some(shop.other)).await.unwrap();
    shop.open(shop.home, shop.today(), 5.0).await.unwrap();
    shop.pay(5.0, "cash", None).await.unwrap();
}

#[sqlx::test]
async fn a_retried_expense_is_recorded_once(db: PgPool) {
    let shop = shop(db).await;
    let mut body = json!({"requestId": Uuid::new_v4(), "branchId": shop.home,
        "date": shop.today(), "amount": 3, "paymentType": "cash", "reason": "Water"});
    for _ in 0..2 {
        service::record_expense(
            &shop.state,
            serde_json::from_value(body.clone()).unwrap(),
            "till",
        )
        .await
        .unwrap();
    }
    body["amount"] = json!(4);
    let changed =
        service::record_expense(&shop.state, serde_json::from_value(body).unwrap(), "till").await;
    assert!(matches!(changed, Err(AppError::Conflict(_))));
    let report = shop.report(shop.home, shop.today()).await;
    assert_eq!(report.figures.expenses.len(), 1);
}

#[sqlx::test]
async fn future_days_cannot_be_written(db: PgPool) {
    let shop = shop(db).await;
    let tomorrow = shop.today() + Duration::days(1);
    assert!(message(shop.open(shop.home, tomorrow, 5.0).await).contains("earlier day"));
}

/// A payment in flight when closing starts is either in the frozen figures or
/// refused, never taken and left out.
#[sqlx::test]
async fn closing_waits_for_a_payment_in_flight(db: PgPool) {
    let shop = shop(db).await;
    let (home, today) = (shop.home, shop.today());
    shop.open(home, today, 0.0).await.unwrap();
    let seen = shop.report(home, today).await;

    let mut tx = shop.db.begin().await.unwrap();
    super::ensure_open(&shop.state, &mut tx, home)
        .await
        .unwrap();
    sqlx::query("INSERT INTO invoice_payments(invoice_id,amount,payment_type) VALUES($1,5,'cash')")
        .bind(shop.invoice)
        .execute(&mut *tx)
        .await
        .unwrap();
    let state = shop.state.clone();
    let closing = tokio::spawn(async move {
        service::close_day(&state, Shop::close_input(&seen, 0.0, ""), "till").await
    });
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    assert!(!closing.is_finished());
    tx.commit().await.unwrap();
    assert!(message(closing.await.unwrap()).contains("since this page loaded"));
}

/// Rows written before payments recorded a branch, and imports since, take
/// the invoice's: the trigger is what guarantees it.
#[sqlx::test]
async fn a_payment_written_without_a_branch_takes_the_invoices(db: PgPool) {
    let shop = shop(db).await;
    let branch: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO invoice_payments(invoice_id,amount,payment_type) VALUES($1,5,NULL) RETURNING branch_id",
    )
    .bind(shop.invoice)
    .fetch_one(&shop.db)
    .await
    .unwrap();
    assert_eq!(branch, Some(shop.home));
    // With no method it can't be matched to any count.
    let report = shop.report(shop.home, shop.today()).await;
    assert_eq!(tender(&report, "unknown").net, 5.0);
    assert_eq!(report.figures.summary.unknown_method_count, 1);
}
