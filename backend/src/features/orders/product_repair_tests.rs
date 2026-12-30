//! Repairs of premade products: altering something sold off the shelf so it
//! fits the customer.

use super::{service, types::*};
use crate::{
    error::AppError,
    features::{invoices, notifications, returns},
    list::{parse, ListParams, RawListParams},
    state::AppState,
    test_support,
};
use serde_json::{from_value, json, Value};
use sqlx::PgPool;
use uuid::Uuid;

struct Sale {
    state: AppState,
    invoice: Uuid,
    item: Uuid,
    customer: Uuid,
    product: Uuid,
    branch: Uuid,
}

async fn customer(db: &PgPool, name: &str, mobile: &str) -> Uuid {
    sqlx::query_scalar("INSERT INTO customers(name,mobile_no) VALUES($1,$2) RETURNING id")
        .bind(name)
        .bind(mobile)
        .fetch_one(db)
        .await
        .unwrap()
}

fn sale_body(product: Uuid, branch: Uuid, buyer: Option<Uuid>, quantity: f64) -> Value {
    json!({
        "expectedVatRate": 0.1, "discount": 0, "discountUnit": "amount",
        "collectionMethod": "pickup", "branchId": branch, "issuingBranchId": branch,
        "customerId": buyer, "customers": [], "giftCards": [], "giftCardRedemptions": [],
        "products": [{
            "productId": product, "quantity": quantity, "unitPrice": 20, "branchId": branch
        }]
    })
}

async fn product_item(db: &PgPool, invoice: Uuid) -> Uuid {
    sqlx::query_scalar("SELECT id FROM invoice_items WHERE invoice_id=$1 AND kind='product'")
        .bind(invoice)
        .fetch_one(db)
        .await
        .unwrap()
}

/// A sale of `quantity` premade thobes; `walk_in` leaves the buyer unnamed.
async fn sale(db: &PgPool, quantity: f64, walk_in: bool) -> Sale {
    crate::seed::run_reference_data(db).await.unwrap();
    let branch: Uuid = sqlx::query_scalar(
        "INSERT INTO branch(name,receives_orders,holds_stock) VALUES('Main',true,true) RETURNING id",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let product: Uuid = sqlx::query_scalar(
        "INSERT INTO products(name,unit_price) VALUES('White Thobe L',20) RETURNING id",
    )
    .fetch_one(db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,100)")
        .bind(product)
        .bind(branch)
        .execute(db)
        .await
        .unwrap();
    let customer = customer(db, "Buyer", "33112233").await;
    let state = test_support::state(db.clone(), None, None).await;
    let buyer = (!walk_in).then_some(customer);
    let invoice = invoices::service::create_invoice(
        &state,
        from_value(sale_body(product, branch, buyer, quantity)).unwrap(),
        "staff",
    )
    .await
    .unwrap()
    .id;
    let item = product_item(db, invoice).await;
    Sale {
        state,
        invoice,
        item,
        customer,
        product,
        branch,
    }
}

async fn book(sale: &Sale, body: Value) -> Result<CreatedRepairs, AppError> {
    service::create_repairs(&sale.state, from_value(body).unwrap(), "staff").await
}

fn one(item: Uuid) -> Value {
    json!({ "items": [{ "productItemId": item, "reason": "Shorten sleeves" }] })
}

fn message(error: AppError) -> String {
    match error {
        AppError::BadRequest(message) | AppError::Conflict(message) => message,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

async fn set_status(sale: &Sale, repair: Uuid, status: &str) -> RepairListItem {
    let input = from_value(json!({ "status": status })).unwrap();
    service::update_repair(&sale.state, repair, input, "staff")
        .await
        .unwrap()
}

#[sqlx::test]
async fn a_premade_product_is_repaired_from_booking_to_handover(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    // Free unless staff say otherwise, and bookable as soon as it is sold.
    let created = book(&sale, one(sale.item)).await.unwrap();
    let repair = created.repair_ids[0];

    let page = service::list_all_repairs(&sale.state, &ListParams::default())
        .await
        .unwrap();
    let row = &page.data[0];
    assert_eq!(page.total, 1);
    assert_eq!((row.order_id, row.order_number), (None, None));
    assert_eq!(row.product_item_id, Some(sale.item));
    assert_eq!(row.garment, "White Thobe L");
    assert_eq!(row.customer_id, sale.customer);
    assert_eq!(row.invoice_id, sale.invoice);
    assert_eq!(row.pickup_invoice_id, created.invoice_id);
    assert_eq!((row.charge, row.payment_status.as_str()), (0.0, "paid"));
    let bill = invoices::service::get_invoice(&sale.state, created.invoice_id)
        .await
        .unwrap();
    assert_eq!(
        bill.lines[0].description,
        format!(
            "Repair for White Thobe L (INV-{}) — Shorten sleeves",
            row.invoice_number
        )
    );

    let priced = from_value(json!({ "charge": 3.0, "reason": "Take in waist" })).unwrap();
    let priced = service::update_repair(&sale.state, repair, priced, "staff")
        .await
        .unwrap();
    assert_eq!((priced.charge, priced.balance_due), (3.0, 3.0));

    set_status(&sale, repair, "in_progress").await;
    assert_eq!(
        set_status(&sale, repair, "completed").await.status,
        "completed"
    );
    let collected = service::receive_repair(
        &sale.state,
        repair,
        &test_support::paid(&[(3.0, crate::features::invoices::types::PaymentType::Cash)]),
        None,
        "staff",
    )
    .await
    .unwrap();
    assert_eq!(
        (collected.status.as_str(), collected.balance_due),
        ("received", 0.0)
    );
}

#[sqlx::test]
async fn a_ready_product_repair_notifies_under_its_own_invoice(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    let created = book(&sale, one(sale.item)).await.unwrap();
    let repair = created.repair_ids[0];
    set_status(&sale, repair, "completed").await;

    let notice = || {
        from_value(json!({
            "kind": "invoice_ready", "requestId": Uuid::new_v4(), "repairId": repair
        }))
        .unwrap()
    };
    let draft = notifications::service::prepare(&sale.state, created.invoice_id, notice(), "staff")
        .await
        .unwrap();
    assert_eq!(draft.recipients.len(), 1);
    assert_eq!(draft.recipients[0].normalized_mobile, "+97333112233");
    assert_eq!(draft.snapshot.invoice_kind.as_deref(), Some("repair"));
    assert!(matches!(
        notifications::service::prepare(&sale.state, sale.invoice, notice(), "staff").await,
        Err(AppError::NotFound(_))
    ));

    let sql = format!(
        "SELECT reference, eligible FROM ({}) a WHERE kind = 'repair_ready'",
        include_str!("../notifications/attention.sql")
    );
    let rows: Vec<(String, bool)> = sqlx::query_as(&sql).fetch_all(&db).await.unwrap();
    assert_eq!(
        rows,
        [(format!("REP-{} repair", created.invoice_number), true)]
    );

    // Reopening it makes the prepared notice stale, as for a tailored order.
    set_status(&sale, repair, "in_progress").await;
    let revision: i64 =
        sqlx::query_scalar("SELECT notification_revision FROM invoices WHERE id=$1")
            .bind(created.invoice_id)
            .fetch_one(&db)
            .await
            .unwrap();
    assert!(revision > draft.snapshot.revision);
}

#[sqlx::test]
async fn a_line_cannot_have_more_pieces_in_repair_than_the_customer_holds(db: PgPool) {
    let sale = sale(&db, 2.0, false).await;
    let three = json!({ "items": vec![
        json!({ "productItemId": sale.item, "reason": "Hem" }); 3
    ] });
    assert!(message(book(&sale, three).await.unwrap_err()).contains("2 left to repair"));

    let two = json!({ "items": vec![
        json!({ "productItemId": sale.item, "reason": "Hem" }); 2
    ] });
    let created = book(&sale, two).await.unwrap();
    assert_eq!(created.repair_ids.len(), 2);
    assert!(message(book(&sale, one(sale.item)).await.unwrap_err()).contains("0 left"));

    // Handed back, a piece can come in again.
    set_status(&sale, created.repair_ids[0], "completed").await;
    service::receive_repair(&sale.state, created.repair_ids[0], &[], None, "staff")
        .await
        .unwrap();
    book(&sale, one(sale.item)).await.unwrap();
}

#[sqlx::test]
async fn the_customer_comes_from_the_sale_or_is_chosen_for_a_walk_in(db: PgPool) {
    let sale = sale(&db, 1.0, true).await;
    assert!(message(book(&sale, one(sale.item)).await.unwrap_err()).contains("choose the customer"));
    let mut body = one(sale.item);
    body["customerId"] = json!(sale.customer);
    let created = book(&sale, body).await.unwrap();
    let row = service::update_repair(
        &sale.state,
        created.repair_ids[0],
        from_value(json!({ "notes": "Friday" })).unwrap(),
        "staff",
    )
    .await
    .unwrap();
    assert_eq!(row.customer_name, "Buyer");
}

#[sqlx::test]
async fn a_named_sale_refuses_a_different_customer(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    let mut body = one(sale.item);
    body["customerId"] = json!(customer(&db, "Someone else", "33445566").await);
    assert!(message(book(&sale, body).await.unwrap_err()).contains("same customer"));
}

#[sqlx::test]
async fn each_garment_names_exactly_one_of_an_order_and_a_product(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    for item in [
        json!({ "reason": "Hem" }),
        json!({ "reason": "Hem", "productItemId": sale.item, "orderId": Uuid::new_v4() }),
    ] {
        let refused = book(&sale, json!({ "items": [item] })).await.unwrap_err();
        assert!(message(refused).contains("either an orderId or a productItemId"));
    }
}

#[sqlx::test]
async fn measurements_are_saved_for_the_customer_and_printed_on_the_slip(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    let body = json!({ "items": [{
        "productItemId": sale.item, "reason": "Fit to size",
        "measurement": { "date": "2026-12-01", "type": "body", "fit": "medium", "chest": 52 }
    }] });
    let created = book(&sale, body).await.unwrap();
    let owner: Uuid = sqlx::query_scalar(
        "SELECT m.customer_id FROM order_repairs r JOIN measurements m ON m.id=r.fixed_measurement_id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(owner, sale.customer);
    let html = super::repair_document::render_repair_document(&sale.state, created.repair_ids[0])
        .await
        .unwrap();
    assert!(html.contains("White Thobe L"));
    assert!(html.contains(r#"class="thob-value">52</text>"#));
}

#[sqlx::test]
async fn a_slip_without_its_own_measurements_prints_the_customers_latest(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    // Entered out of order: the newest visit is by date, not by entry.
    for (date, chest) in [("2026-12-02", 54.0), ("2026-11-01", 51.0)] {
        sqlx::query(
            "INSERT INTO measurements (customer_id, measurement_date, chest) VALUES ($1, $2::date, $3)",
        )
        .bind(sale.customer)
        .bind(chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap())
        .bind(chest)
        .execute(&db)
        .await
        .unwrap();
    }
    let created = book(&sale, one(sale.item)).await.unwrap();
    let html = super::repair_document::render_repair_document(&sale.state, created.repair_ids[0])
        .await
        .unwrap();
    assert!(html.contains("recorded on 2026-12-02"));
    assert!(html.contains(r#"class="thob-value">54</text>"#));
}

#[sqlx::test]
async fn a_product_in_repair_cannot_be_returned_until_it_is_finished(db: PgPool) {
    let sale = sale(&db, 2.0, false).await;
    let created = book(&sale, one(sale.item)).await.unwrap();
    let give_back = |quantity: f64| {
        from_value(json!({
            "requestId": Uuid::new_v4(), "reason": "Wrong colour", "refund": { "timing": "later" },
            "lines": [{ "lineId": sale.item, "quantity": quantity, "restock": false }]
        }))
        .unwrap()
    };
    let refused =
        returns::service::create_return(&sale.state, sale.invoice, give_back(2.0), "staff").await;
    assert!(message(refused.err().unwrap()).contains("being repaired"));
    // The piece that isn't in the workshop can go back.
    returns::service::create_return(&sale.state, sale.invoice, give_back(1.0), "staff")
        .await
        .unwrap();
    assert!(message(book(&sale, one(sale.item)).await.unwrap_err()).contains("0 left"));
    set_status(&sale, created.repair_ids[0], "cancelled").await;
    returns::service::create_return(&sale.state, sale.invoice, give_back(1.0), "staff")
        .await
        .unwrap();
}

#[sqlx::test]
async fn editing_the_sale_keeps_the_repair_on_its_product(db: PgPool) {
    let sale = sale(&db, 2.0, false).await;
    let created = book(&sale, one(sale.item)).await.unwrap();
    let edit = |body: Value| {
        invoices::service::update_invoice(
            &sale.state,
            sale.invoice,
            from_value(body).unwrap(),
            "staff",
            false,
        )
    };

    let mut body = sale_body(sale.product, sale.branch, Some(sale.customer), 1.0);
    // Dropping the line, even for an identical new one, would lose the repair.
    assert!(message(edit(body.clone()).await.err().unwrap()).contains("has a repair"));

    body["products"][0]["originalItemId"] = json!(sale.item);
    edit(body.clone()).await.unwrap();
    let rebuilt = product_item(&db, sale.invoice).await;
    assert_ne!(rebuilt, sale.item);
    let repair = set_status(&sale, created.repair_ids[0], "in_progress").await;
    assert_eq!(repair.product_item_id, Some(rebuilt));

    // Fewer pieces than are in repair, or another product, are refused too.
    body["products"][0]["originalItemId"] = json!(rebuilt);
    body["products"][0]["quantity"] = json!(0.5);
    assert!(message(edit(body.clone()).await.err().unwrap()).contains("has a repair"));
    let other: Uuid =
        sqlx::query_scalar("INSERT INTO products(name,unit_price) VALUES('Shoes',9) RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
    sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,9)")
        .bind(other)
        .bind(sale.branch)
        .execute(&db)
        .await
        .unwrap();
    body["products"][0]["quantity"] = json!(1);
    body["products"][0]["productId"] = json!(other);
    assert!(message(edit(body).await.err().unwrap()).contains("has a repair"));
}

#[sqlx::test]
async fn editing_a_sale_keeps_a_repair_on_a_packaged_product(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    let package: Uuid = sqlx::query_scalar(
        "INSERT INTO packages(name,price,thobe_count) VALUES('Eid set',30,0) RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO package_products(package_id,product_id,quantity) VALUES($1,$2,1)")
        .bind(package)
        .bind(sale.product)
        .execute(&db)
        .await
        .unwrap();
    let mut body = sale_body(sale.product, sale.branch, Some(sale.customer), 1.0);
    body["products"] = json!([]);
    body["packages"] = json!([{ "key": "a", "packageId": package, "branchId": sale.branch }]);
    let invoice =
        invoices::service::create_invoice(&sale.state, from_value(body.clone()).unwrap(), "staff")
            .await
            .unwrap()
            .id;
    let created = book(&sale, one(product_item(&db, invoice).await))
        .await
        .unwrap();
    let kept: Uuid = sqlx::query_scalar("SELECT id FROM invoice_packages WHERE invoice_id=$1")
        .bind(invoice)
        .fetch_one(&db)
        .await
        .unwrap();
    body["packages"][0]["originalPackageId"] = json!(kept);
    invoices::service::update_invoice(
        &sale.state,
        invoice,
        from_value(body).unwrap(),
        "staff",
        false,
    )
    .await
    .unwrap();
    let repair = set_status(&sale, created.repair_ids[0], "in_progress").await;
    assert_eq!(
        repair.product_item_id,
        Some(product_item(&db, invoice).await)
    );
}

/// "Any size of" a family, with one piece of the same size from each branch:
/// the package holds two lines of one product.
#[sqlx::test]
async fn editing_a_package_keeps_repairs_on_pieces_from_two_locations(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    let second: Uuid = sqlx::query_scalar(
        "INSERT INTO branch(name,receives_orders,holds_stock) VALUES('Second',true,true) RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    let family: Uuid = sqlx::query_scalar(
        "INSERT INTO product_families(name,unit_price) VALUES('White Thobe',20) RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    let package: Uuid = sqlx::query_scalar(
        "INSERT INTO packages(name,price,thobe_count) VALUES('Eid set',30,0) RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    for (statement, a, b) in [
        (
            "UPDATE products SET family_id=$1 WHERE id=$2",
            family,
            sale.product,
        ),
        (
            "INSERT INTO package_products(package_id,family_id,quantity) VALUES($1,$2,2)",
            package,
            family,
        ),
        (
            "INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,9)",
            sale.product,
            second,
        ),
    ] {
        sqlx::query(statement)
            .bind(a)
            .bind(b)
            .execute(&db)
            .await
            .unwrap();
    }
    let choice = |branch: Uuid, quantity: i32| {
        json!({
            "familyId": family, "productId": sale.product,
            "quantity": quantity, "branchId": branch
        })
    };
    let mut body = sale_body(sale.product, sale.branch, Some(sale.customer), 1.0);
    body["products"] = json!([]);
    body["packages"] = json!([{
        "key": "a", "packageId": package, "branchId": sale.branch,
        "choices": [choice(sale.branch, 1), choice(second, 1)]
    }]);
    let invoice =
        invoices::service::create_invoice(&sale.state, from_value(body.clone()).unwrap(), "staff")
            .await
            .unwrap()
            .id;
    let lines: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM invoice_items WHERE invoice_id=$1 ORDER BY id")
            .bind(invoice)
            .fetch_all(&db)
            .await
            .unwrap();
    assert_eq!(lines.len(), 2);
    for line in lines {
        book(&sale, one(line)).await.unwrap();
    }

    // Unchanged first, then both pieces moved to one location.
    for (choices, expected) in [
        (
            json!([choice(sale.branch, 1), choice(second, 1)]),
            vec![(sale.branch, 1_i64), (second, 1)],
        ),
        (json!([choice(second, 2)]), vec![(second, 2)]),
        // And split again: one line's repairs go to two.
        (
            json!([choice(sale.branch, 1), choice(second, 1)]),
            vec![(sale.branch, 1), (second, 1)],
        ),
    ] {
        let kept: Uuid = sqlx::query_scalar("SELECT id FROM invoice_packages WHERE invoice_id=$1")
            .bind(invoice)
            .fetch_one(&db)
            .await
            .unwrap();
        body["packages"][0]["originalPackageId"] = json!(kept);
        body["packages"][0]["choices"] = choices;
        invoices::service::update_invoice(
            &sale.state,
            invoice,
            from_value(body.clone()).unwrap(),
            "staff",
            false,
        )
        .await
        .unwrap();
        let mut repairs: Vec<(Uuid, i64)> = sqlx::query_as(
            "SELECT ii.branch_id, count(*) FROM order_repairs r
             JOIN invoice_items ii ON ii.id=r.product_item_id
             WHERE ii.invoice_id=$1 GROUP BY ii.branch_id",
        )
        .bind(invoice)
        .fetch_all(&db)
        .await
        .unwrap();
        repairs.sort();
        let mut expected = expected;
        expected.sort();
        assert_eq!(repairs, expected);
    }
}

#[sqlx::test]
async fn a_part_piece_is_not_room_for_a_repair(db: PgPool) {
    let sale = sale(&db, 2.0, false).await;
    let give_back = |quantity: f64| {
        from_value(json!({
            "requestId": Uuid::new_v4(), "reason": "Wrong colour", "refund": { "timing": "later" },
            "lines": [{ "lineId": sale.item, "quantity": quantity, "restock": false }]
        }))
        .unwrap()
    };
    let created = book(&sale, one(sale.item)).await.unwrap();
    // Half a piece left could not hold the one in the workshop.
    let refused =
        returns::service::create_return(&sale.state, sale.invoice, give_back(1.5), "staff").await;
    assert!(message(refused.err().unwrap()).contains("being repaired"));
    set_status(&sale, created.repair_ids[0], "cancelled").await;
    returns::service::create_return(&sale.state, sale.invoice, give_back(1.5), "staff")
        .await
        .unwrap();
    assert!(message(book(&sale, one(sale.item)).await.unwrap_err()).contains("0 left"));
}

#[sqlx::test]
async fn measurements_sent_with_every_piece_are_one_visit_on_each_slip(db: PgPool) {
    let sale = sale(&db, 2.0, false).await;
    // Finer than the column keeps, so the saved row differs from what was sent.
    let piece = json!({
        "productItemId": sale.item, "reason": "Fit to size",
        "measurement": { "date": "2026-12-01", "type": "body", "fit": "medium", "chest": 42.1234 }
    });
    let created = book(&sale, json!({ "items": [piece.clone(), piece] }))
        .await
        .unwrap();
    let fixed: Vec<Option<Uuid>> =
        sqlx::query_scalar("SELECT fixed_measurement_id FROM order_repairs WHERE invoice_id=$1")
            .bind(created.invoice_id)
            .fetch_all(&db)
            .await
            .unwrap();
    assert_eq!(fixed.len(), 2);
    assert!(fixed[0].is_some());
    assert_eq!(fixed[0], fixed[1]);
    let visits: i64 = sqlx::query_scalar("SELECT count(*) FROM measurements WHERE customer_id=$1")
        .bind(sale.customer)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(visits, 1);
}

#[sqlx::test]
async fn the_picker_finds_sold_products_that_can_still_be_repaired(db: PgPool) {
    let sale = sale(&db, 1.0, false).await;
    let search = || {
        parse(RawListParams {
            page: None,
            per_page: None,
            sort: None,
            filters: Some(
                json!([
                    { "id": "customerName", "operator": "iLike", "value": "buy", "variant": "text" },
                    { "id": "available", "operator": "gt", "value": "0", "variant": "number" },
                ])
                .to_string(),
            ),
            join_operator: None,
        })
        .unwrap()
    };
    let found = service::list_sold_products(&sale.state, &search())
        .await
        .unwrap();
    assert_eq!(found.data[0].id, sale.item);
    assert_eq!(found.data[0].available, 1);
    assert_eq!(found.data[0].customers[0].customer_id, sale.customer);
    book(&sale, one(sale.item)).await.unwrap();
    let left = service::list_sold_products(&sale.state, &search())
        .await
        .unwrap();
    assert_eq!(left.total, 0);
}

/// A visit's picker offers the customer's own sales and walk-in ones, which
/// name nobody, by product or by invoice number.
#[sqlx::test]
async fn a_visit_can_add_the_customers_sales_and_walk_in_ones(db: PgPool) {
    let named = sale(&db, 1.0, false).await;
    let walk_in = invoices::service::create_invoice(
        &named.state,
        from_value(sale_body(named.product, named.branch, None, 1.0)).unwrap(),
        "staff",
    )
    .await
    .unwrap()
    .id;
    let walk_in_item = product_item(&db, walk_in).await;
    let walk_in_number: i64 = sqlx::query_scalar("SELECT invoice_number FROM invoices WHERE id=$1")
        .bind(walk_in)
        .fetch_one(&db)
        .await
        .unwrap();
    let other = customer(&db, "Buyer Junior", "33112233").await;
    let pick = |customer: Uuid, text: String| {
        let state = named.state.clone();
        async move {
            let params = parse(RawListParams {
                page: None,
                per_page: None,
                sort: None,
                filters: Some(
                    json!([
                        { "id": "repairableFor", "operator": "inArray",
                          "value": [customer, "walk-in"], "variant": "multiSelect" },
                        { "id": "searchText", "operator": "iLike", "value": text, "variant": "text" },
                    ])
                    .to_string(),
                ),
                join_operator: None,
            })
            .unwrap();
            let page = service::list_sold_products(&state, &params).await.unwrap();
            let mut ids: Vec<Uuid> = page.data.iter().map(|row| row.id).collect();
            ids.sort();
            ids
        }
    };
    let mut both = vec![named.item, walk_in_item];
    both.sort();
    assert_eq!(pick(named.customer, "white thobe".into()).await, both);
    assert_eq!(
        pick(named.customer, format!("INV-{walk_in_number}")).await,
        [walk_in_item]
    );
    // Same mobile and a similar name, but not their sale.
    assert_eq!(pick(other, "white thobe".into()).await, [walk_in_item]);
    // And the two really can share a visit.
    let created = book(
        &named,
        json!({ "items": [
            { "productItemId": named.item, "reason": "Hem" },
            { "productItemId": walk_in_item, "reason": "Hem" },
        ] }),
    )
    .await
    .unwrap();
    assert_eq!(created.repair_ids.len(), 2);
}

#[sqlx::test]
async fn a_tailored_garment_and_a_product_can_share_one_visit(db: PgPool) {
    let sale = sale(&db, 1.0, true).await;
    let (_, orders, _, _) = {
        // The tailored order's customer, once the fixture's duplicate is freed.
        sqlx::query("UPDATE customers SET mobile_no='39990000' WHERE id=$1")
            .bind(sale.customer)
            .execute(&db)
            .await
            .unwrap();
        test_support::invoice(&db, 1, false).await
    };
    test_support::collect(&db, orders[0]).await;
    let created = book(
        &sale,
        json!({ "items": [
            { "productItemId": sale.item, "reason": "Hem", "charge": 1 },
            { "orderId": orders[0], "reason": "Collar", "charge": 2 },
        ] }),
    )
    .await
    .unwrap();
    let page = service::list_all_repairs(&sale.state, &ListParams::default())
        .await
        .unwrap();
    assert_eq!(page.total, 2);
    assert!(page.data.iter().all(|row| {
        row.repair_invoice_id == created.invoice_id && row.customer_name == "First Customer"
    }));
}
