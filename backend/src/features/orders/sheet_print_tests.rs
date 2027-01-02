//! Which orders have their production sheet on paper, and which were changed
//! after it was printed.

use crate::{error::AppError, list::ListParams, state::AppState, test_support};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use super::{
    document::render_order_sheets,
    service,
    types::{DismissSheetsInput, OrderListItem, OrderSheets, RecordSheetPrintsInput, SheetOrder},
};

async fn order(state: &AppState, id: Uuid) -> OrderListItem {
    service::get_order(state, id).await.unwrap().order
}

async fn status(state: &AppState, id: Uuid) -> String {
    order(state, id).await.sheet_status
}

async fn confirm(state: &AppState, sheets: OrderSheets) {
    service::record_sheet_prints(
        state,
        RecordSheetPrintsInput {
            orders: sheets.orders,
        },
        "printer",
    )
    .await
    .unwrap();
}

async fn run(db: &PgPool, sql: &str, id: Uuid) {
    sqlx::query(sql).bind(id).execute(db).await.unwrap();
}

#[sqlx::test]
async fn a_sheet_counts_as_printed_only_once_confirmed(db: PgPool) {
    let (invoice, orders, _, _) = test_support::invoice(&db, 2, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    assert_eq!(status(&state, orders[0]).await, "not_printed");

    // Both orders are on the one sheet, whichever was asked for.
    let sheets = render_order_sheets(&state, &orders[..1]).await.unwrap();
    assert_eq!(sheets.orders.len(), 2);
    assert_eq!(status(&state, orders[0]).await, "not_printed");

    confirm(&state, sheets).await;
    for id in &orders {
        let printed = order(&state, *id).await;
        assert_eq!(printed.sheet_status, "printed");
        assert_eq!(printed.sheet_printed_by.as_deref(), Some("printer"));
        assert!(printed.sheet_printed_at.is_some());
    }

    // Money and progress change nothing the workshop reads.
    run(
        &db,
        "INSERT INTO invoice_payments(invoice_id,amount,payment_type) VALUES($1,10,'cash')",
        invoice,
    )
    .await;
    run(
        &db,
        "UPDATE orders SET price=90, more_details='  ' WHERE id=$1",
        orders[0],
    )
    .await;
    assert_eq!(status(&state, orders[0]).await, "printed");

    // One garment's design is its own; the promised date is everybody's.
    run(&db, "UPDATE orders SET collar='3' WHERE id=$1", orders[0]).await;
    assert_eq!(status(&state, orders[0]).await, "changed");
    assert_eq!(status(&state, orders[1]).await, "printed");
    run(
        &db,
        "UPDATE invoices SET target_date='2026-12-31' WHERE id=$1",
        invoice,
    )
    .await;
    assert_eq!(status(&state, orders[1]).await, "changed");

    let reprint = render_order_sheets(&state, &orders).await.unwrap();
    confirm(&state, reprint).await;
    assert_eq!(status(&state, orders[0]).await, "printed");
}

#[sqlx::test]
async fn an_order_edited_while_its_sheet_was_printing_reads_as_changed(db: PgPool) {
    let (_, orders, _, _) = test_support::invoice(&db, 1, false).await;
    let state = test_support::state(db.clone(), None, None).await;
    let sheets = render_order_sheets(&state, &orders).await.unwrap();
    run(
        &db,
        "UPDATE orders SET material_amount=4 WHERE id=$1",
        orders[0],
    )
    .await;
    confirm(&state, sheets).await;
    assert_eq!(status(&state, orders[0]).await, "changed");
}

#[sqlx::test]
async fn sheets_of_several_invoices_print_together_each_with_its_own_date(db: PgPool) {
    let (first, first_orders, _, _) = test_support::invoice(&db, 1, false).await;
    // The same customer, cut to the same measurements, on another invoice.
    let second: Uuid = sqlx::query_scalar(
        "INSERT INTO invoices(branch_id,total_price,vat_rate,taxable_amount,vat_amount)
         SELECT branch_id,total_price,vat_rate,taxable_amount,vat_amount
         FROM invoices WHERE id=$1 RETURNING id",
    )
    .bind(first)
    .fetch_one(&db)
    .await
    .unwrap();
    let second_order: Uuid = sqlx::query_scalar(
        "INSERT INTO orders(invoice_id,measurement_id,material_source,customer_material_description,material_amount,price)
         SELECT $1,measurement_id,material_source,customer_material_description,material_amount,price
         FROM orders WHERE id=$2 RETURNING id",
    )
    .bind(second)
    .bind(first_orders[0])
    .fetch_one(&db)
    .await
    .unwrap();
    for (invoice, date) in [(first, "2026-08-06"), (second, "2026-09-07")] {
        sqlx::query("UPDATE invoices SET target_date=$2::text::date WHERE id=$1")
            .bind(invoice)
            .bind(date)
            .execute(&db)
            .await
            .unwrap();
    }
    let state = test_support::state(db.clone(), None, None).await;
    let sheets = render_order_sheets(&state, &[first_orders[0], second_order, first_orders[0]])
        .await
        .unwrap();
    assert_eq!(sheets.orders.len(), 2);
    assert_eq!(
        sheets
            .html
            .matches("<main class=\"production-sheet\">")
            .count(),
        2
    );
    assert!(sheets.html.contains("06-08-2026"));
    assert!(sheets.html.contains("07-09-2026"));

    for ids in [vec![], vec![first_orders[0]; 51]] {
        let refused = render_order_sheets(&state, &ids).await.unwrap_err();
        assert!(matches!(refused, AppError::BadRequest(_)), "{refused:?}");
    }
}

#[sqlx::test]
async fn the_list_filters_on_the_sheet_and_orders_can_be_assumed_printed(db: PgPool) {
    // Neither order has been started; only the first is assumed printed.
    let (_, orders, _, _) = test_support::invoice(&db, 2, false).await;
    run(&db, "SELECT assume_order_sheets_printed($1)", orders[0]).await;
    let state = test_support::state(db.clone(), None, None).await;
    let to_print = ListParams {
        page: 1,
        per_page: Some(20),
        filters: serde_json::from_value(json!([
            {"id":"sheetStatus","value":["not_printed","changed"],"variant":"multiSelect","operator":"inArray"},
        ]))
        .unwrap(),
        ..Default::default()
    };
    let page = service::list_orders(&state, &to_print).await.unwrap();
    let waiting: Vec<_> = page.data.iter().map(|order| order.id).collect();
    assert_eq!(waiting, [orders[1]]);
    let assumed = order(&state, orders[0]).await;
    assert_eq!(assumed.sheet_status, "printed");
    assert!(assumed.sheet_printed_at.is_none());

    // As the migration calls it: every order, started or not.
    sqlx::query("SELECT assume_order_sheets_printed()")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(status(&state, orders[1]).await, "printed");
}

#[sqlx::test]
async fn renaming_the_fabric_outdates_the_sheet_but_a_new_price_or_picture_does_not(db: PgPool) {
    let (_, orders, _, _) = test_support::invoice(&db, 1, false).await;
    let material: Uuid = sqlx::query_scalar(
        "INSERT INTO materials(name,sku,unit,junior_price,normal_price,large_price)
         VALUES('Zabrjad 1','ZAB-1','meter',10,20,30) RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE orders SET material_source='shop', material_id=$2,
             customer_material_description=NULL, collar='x'
         WHERE id=$1",
    )
    .bind(orders[0])
    .bind(material)
    .execute(&db)
    .await
    .unwrap();
    let option: Uuid = sqlx::query_scalar(
        "INSERT INTO design_options(category,slug,label) VALUES('neck','x','X') RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    let state = test_support::state(db.clone(), None, None).await;
    let sheets = render_order_sheets(&state, &orders).await.unwrap();
    confirm(&state, sheets).await;

    run(
        &db,
        "UPDATE materials SET normal_price=25, name='Zabrjad one' WHERE id=$1",
        material,
    )
    .await;
    run(
        &db,
        "UPDATE design_options SET label='Y', image='\\x00', image_version=2 WHERE id=$1",
        option,
    )
    .await;
    assert_eq!(status(&state, orders[0]).await, "printed");

    // The sheet names the fabric by its SKU, or by its name without one.
    run(
        &db,
        "UPDATE materials SET sku='ZAB-01' WHERE id=$1",
        material,
    )
    .await;
    assert_eq!(status(&state, orders[0]).await, "changed");
}

async fn dismiss(state: &AppState, orders: &[&OrderListItem]) -> Result<(), AppError> {
    let orders = orders
        .iter()
        .map(|order| SheetOrder {
            order_number: order.order_number,
            version: order.sheet_version.clone(),
        })
        .collect();
    service::dismiss_sheets(state, DismissSheetsInput { orders }, "foreman").await
}

#[sqlx::test]
async fn a_dismissed_reprint_covers_only_the_change_staff_saw(db: PgPool) {
    let (_, orders, _, _) = test_support::invoice(&db, 1, false).await;
    let id = orders[0];
    let state = test_support::state(db.clone(), None, None).await;
    let sheets = render_order_sheets(&state, &orders).await.unwrap();
    confirm(&state, sheets).await;

    run(&db, "UPDATE orders SET collar='2' WHERE id=$1", id).await;
    let seen = order(&state, id).await;
    dismiss(&state, &[&seen]).await.unwrap();
    let dismissed = order(&state, id).await;
    assert_eq!(dismissed.sheet_status, "dismissed");
    assert_eq!(dismissed.sheet_dismissed_by.as_deref(), Some("foreman"));
    // Not passed off as a print.
    assert_eq!(dismissed.sheet_printed_by.as_deref(), Some("printer"));
    assert_eq!(dismissed.sheet_printed_at, seen.sheet_printed_at);

    // Changed again: due again, and the earlier change can't be dismissed for it.
    run(&db, "UPDATE orders SET collar='3' WHERE id=$1", id).await;
    assert_eq!(status(&state, id).await, "changed");
    let refused = dismiss(&state, &[&seen]).await.unwrap_err();
    assert!(matches!(refused, AppError::Conflict(_)), "{refused:?}");
    assert_eq!(status(&state, id).await, "changed");

    // Paper of the new version replaces the dismissal: going back to the
    // dismissed details needs a sheet like any other change.
    let reprint = render_order_sheets(&state, &orders).await.unwrap();
    confirm(&state, reprint).await;
    let printed = order(&state, id).await;
    assert_eq!(printed.sheet_status, "printed");
    assert!(printed.sheet_dismissed_at.is_none());
    run(&db, "UPDATE orders SET collar='2' WHERE id=$1", id).await;
    assert_eq!(status(&state, id).await, "changed");
}

#[sqlx::test]
async fn an_order_never_printed_can_need_no_sheet(db: PgPool) {
    let (_, orders, _, _) = test_support::invoice(&db, 2, false).await;
    let id = orders[0];
    let state = test_support::state(db.clone(), None, None).await;
    let seen = order(&state, id).await;
    dismiss(&state, &[&seen]).await.unwrap();
    let waived = order(&state, id).await;
    assert_eq!(waived.sheet_status, "not_needed");
    assert_eq!(waived.sheet_dismissed_by.as_deref(), Some("foreman"));
    assert!(waived.sheet_printed_at.is_none() && waived.sheet_printed_by.is_none());
    assert_eq!(status(&state, orders[1]).await, "not_printed");

    // A change brings it back as what it is: never printed, not out of date.
    run(&db, "UPDATE orders SET collar='2' WHERE id=$1", id).await;
    assert_eq!(status(&state, id).await, "not_printed");

    // All or none: the other order is still as it was seen, this one isn't.
    let other = order(&state, orders[1]).await;
    let refused = dismiss(&state, &[&other, &seen]).await.unwrap_err();
    assert!(matches!(refused, AppError::Conflict(_)), "{refused:?}");
    assert_eq!(status(&state, orders[1]).await, "not_printed");

    let sheets = render_order_sheets(&state, &orders).await.unwrap();
    confirm(&state, sheets).await;
    let printed = order(&state, id).await;
    assert_eq!(printed.sheet_status, "printed");
    assert!(printed.sheet_dismissed_at.is_none());

    assert!(matches!(
        dismiss(&state, &[]).await.unwrap_err(),
        AppError::BadRequest(_)
    ));
}
