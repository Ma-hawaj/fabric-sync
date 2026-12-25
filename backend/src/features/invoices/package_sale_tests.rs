use super::service;
use crate::{error::AppError, features::returns, test_support};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

struct Shop {
    package: Uuid,
    branch: Uuid,
    shirt: Uuid,
    fabric: Uuid,
    other_fabric: Uuid,
    customer: Uuid,
}

async fn id(db: &PgPool, sql: &str) -> Uuid {
    sqlx::query_scalar(sql).fetch_one(db).await.unwrap()
}

/// A 35.00 package of one thobe (list 40) and two products (list 10 and 20),
/// so every line's share is exactly half its list value.
async fn shop(db: &PgPool) -> Shop {
    crate::seed::run_reference_data(db).await.unwrap();
    let branch = id(db, "INSERT INTO branch(name,holds_stock,produces_orders) VALUES('Package shop',true,true) RETURNING id").await;
    let fabric = id(db, "INSERT INTO materials(name,junior_price,normal_price,large_price) VALUES('Included cotton',30,40,50) RETURNING id").await;
    let other_fabric = id(db, "INSERT INTO materials(name,junior_price,normal_price,large_price) VALUES('Silk',80,90,100) RETURNING id").await;
    let shirt = id(
        db,
        "INSERT INTO products(name,unit_price) VALUES('Undershirt',10) RETURNING id",
    )
    .await;
    let ghutra = id(
        db,
        "INSERT INTO products(name,unit_price) VALUES('Ghutra',20) RETURNING id",
    )
    .await;
    let customer = id(
        db,
        "INSERT INTO customers(name,mobile_no) VALUES('Package buyer','33990011') RETURNING id",
    )
    .await;
    let package = id(
        db,
        "INSERT INTO packages(name,price,thobe_count,min_fabric_price,max_fabric_price) VALUES('Eid',35,1,20,40) RETURNING id",
    )
    .await;
    for product in [shirt, ghutra] {
        sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,10)")
            .bind(product)
            .bind(branch)
            .execute(db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO package_products(package_id,product_id,quantity) VALUES($1,$2,1)")
            .bind(package)
            .bind(product)
            .execute(db)
            .await
            .unwrap();
    }
    for material in [fabric, other_fabric] {
        sqlx::query("INSERT INTO material_stock(material_id,branch_id,quantity) VALUES($1,$2,20)")
            .bind(material)
            .bind(branch)
            .execute(db)
            .await
            .unwrap();
    }
    Shop {
        package,
        branch,
        shirt,
        fabric,
        other_fabric,
        customer,
    }
}

fn payload(shop: &Shop) -> Value {
    json!({
        "expectedVatRate": 0.1, "discountUnit": "amount",
        "packages": [{ "key": "a", "packageId": shop.package, "branchId": shop.branch }],
        "customers": [{
            "existingCustomerId": shop.customer,
            "measurement": { "date": "2026-12-01", "type": "body", "fit": "medium" },
            "orders": [{
                "packageKey": "a", "materialId": shop.fabric, "materialAmount": 3.5,
                "materialLocationId": shop.branch, "productionLocationId": shop.branch
            }]
        }]
    })
}

async fn stock(db: &PgPool, product: Uuid) -> f64 {
    sqlx::query_scalar("SELECT quantity::float8 FROM product_stock WHERE product_id=$1")
        .bind(product)
        .fetch_one(db)
        .await
        .unwrap()
}

#[sqlx::test]
async fn selling_a_package_splits_its_price_and_moves_stock(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;

    let created = service::create_invoice(
        &state,
        serde_json::from_value(payload(&shop)).unwrap(),
        "staff",
    )
    .await
    .unwrap();

    assert_eq!(created.total_price, 35.0);
    assert_eq!(stock(&db, shop.shirt).await, 9.0);
    let detail = service::get_invoice(&state, created.id).await.unwrap();
    assert_eq!(detail.packages[0].price, 35.0);
    let mut shares: Vec<f64> = detail.lines.iter().map(|line| line.line_total).collect();
    shares.sort_by(f64::total_cmp);
    assert_eq!(shares, vec![5.0, 10.0, 20.0]);
    assert!(detail
        .lines
        .iter()
        .all(|line| line.package_id == Some(detail.packages[0].id)));

    let html = super::document::render_invoice_document(&state, created.id)
        .await
        .unwrap();
    assert!(html.contains("Eid"));
    assert!(html.contains("35.000"));
    assert!(!html.contains("20.000"), "contents print without prices");

    // Returning one packaged product credits its share, not its list price.
    let context = returns::service::context(&state, created.id).await.unwrap();
    let line = context
        .lines
        .iter()
        .find(|line| line.description == "Undershirt")
        .unwrap();
    returns::service::create_return(
        &state,
        created.id,
        serde_json::from_value(json!({
            "requestId": Uuid::new_v4(), "reason": "Wrong size",
            "lines": [{ "lineId": line.line_id, "quantity": 1, "restock": false }]
        }))
        .unwrap(),
        "staff",
    )
    .await
    .unwrap();
    let detail = service::get_invoice(&state, created.id).await.unwrap();
    assert_eq!(detail.totals.amount_credited, 5.0);
}

#[sqlx::test]
async fn editing_keeps_the_package_as_it_was_sold(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let created = service::create_invoice(
        &state,
        serde_json::from_value(payload(&shop)).unwrap(),
        "staff",
    )
    .await
    .unwrap();
    // Neither a narrower range nor a repriced fabric reaches the sold package.
    sqlx::query("UPDATE packages SET price=99,max_fabric_price=25,is_active=false WHERE id=$1")
        .bind(shop.package)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE materials SET normal_price=90 WHERE id=$1")
        .bind(shop.fabric)
        .execute(&db)
        .await
        .unwrap();

    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    assert_eq!(saved.packages.len(), 1);
    assert!(saved.products.is_empty());
    let order = &saved.customers[0].orders[0];
    assert_eq!(order.package_key, Some(saved.packages[0].key));

    let mut edit = payload(&shop);
    edit["packages"][0]["originalPackageId"] = json!(saved.packages[0].original_package_id);
    edit["customers"][0]["orders"][0]["originalOrderId"] = json!(order.original_order_id);
    let updated = service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();

    assert_eq!(updated.total_price, 35.0);
    assert_eq!(stock(&db, shop.shirt).await, 9.0);
    // Each line keeps the share it was sold at, though its fabric now lists
    // at 90: a later return must credit what the customer paid for it.
    let detail = service::get_invoice(&state, created.id).await.unwrap();
    let mut shares: Vec<f64> = detail.lines.iter().map(|line| line.line_total).collect();
    shares.sort_by(f64::total_cmp);
    assert_eq!(shares, vec![5.0, 10.0, 20.0]);
}

#[sqlx::test]
async fn a_package_is_sold_only_on_its_terms(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;

    let mut wrong_fabric = payload(&shop);
    wrong_fabric["customers"][0]["orders"][0]["materialId"] = json!(shop.other_fabric);
    let mut missing_thobe = payload(&shop);
    missing_thobe["customers"] = json!([]);
    let mut unknown_key = payload(&shop);
    unknown_key["customers"][0]["orders"][0]["packageKey"] = json!("other");

    for input in [wrong_fabric, missing_thobe, unknown_key] {
        let result =
            service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff").await;
        assert!(matches!(result, Err(AppError::BadRequest(_))));
    }

    sqlx::query("UPDATE packages SET is_active=false WHERE id=$1")
        .bind(shop.package)
        .execute(&db)
        .await
        .unwrap();
    let retired = service::create_invoice(
        &state,
        serde_json::from_value(payload(&shop)).unwrap(),
        "staff",
    )
    .await;
    assert!(matches!(retired, Err(AppError::BadRequest(_))));
    assert_eq!(stock(&db, shop.shirt).await, 10.0);
}

#[sqlx::test]
async fn a_package_without_a_range_takes_any_fabric(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    sqlx::query("UPDATE packages SET min_fabric_price=NULL,max_fabric_price=NULL WHERE id=$1")
        .bind(shop.package)
        .execute(&db)
        .await
        .unwrap();
    let mut input = payload(&shop);
    input["customers"][0]["orders"][0]["materialId"] = json!(shop.other_fabric);

    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();

    assert_eq!(created.total_price, 35.0);
}

/// A colour without its own price sells at its family's, and qualifies by it.
#[sqlx::test]
async fn a_colour_qualifies_by_its_family_price(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let family = id(&db, "INSERT INTO material_families(name,junior_price,normal_price,large_price) VALUES('Zabrjad',30,40,50) RETURNING id").await;
    sqlx::query("UPDATE materials SET family_id=$2,junior_price=NULL,normal_price=NULL,large_price=NULL WHERE id=$1")
        .bind(shop.fabric)
        .bind(family)
        .execute(&db)
        .await
        .unwrap();
    let sell = || {
        service::create_invoice(
            &state,
            serde_json::from_value(payload(&shop)).unwrap(),
            "staff",
        )
    };

    assert_eq!(sell().await.unwrap().total_price, 35.0);

    // Repricing the family out of the range takes its colours with it.
    sqlx::query("UPDATE material_families SET normal_price=45 WHERE id=$1")
        .bind(family)
        .execute(&db)
        .await
        .unwrap();
    assert!(matches!(sell().await, Err(AppError::BadRequest(_))));
}

/// An edit can put a saved standalone order in a package thobe's place, which
/// leaves the package at its price and the displaced thobe at list price.
#[sqlx::test]
async fn an_edit_swaps_a_standalone_order_into_a_package(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let mut input = payload(&shop);
    let mut standalone = input["customers"][0]["orders"][0].clone();
    standalone.as_object_mut().unwrap().remove("packageKey");
    input["customers"][0]["orders"]
        .as_array_mut()
        .unwrap()
        .push(standalone);
    let created = service::create_invoice(
        &state,
        serde_json::from_value(input.clone()).unwrap(),
        "staff",
    )
    .await
    .unwrap();
    assert_eq!(created.total_price, 75.0);
    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let orders = &saved.customers[0].orders;
    let find = |packaged: bool| {
        orders
            .iter()
            .find(|order| order.package_key.is_some() == packaged)
            .unwrap()
            .original_order_id
    };

    let mut edit = input;
    edit["packages"][0]["originalPackageId"] = json!(saved.packages[0].original_package_id);
    edit["customers"][0]["orders"][0]["originalOrderId"] = json!(find(false));
    edit["customers"][0]["orders"][1]["originalOrderId"] = json!(find(true));
    let updated = service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();

    assert_eq!(updated.total_price, 75.0);
    let after = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let mut prices: Vec<_> = after.customers[0]
        .orders
        .iter()
        .map(|order| (order.package_key.is_some(), order.price))
        .collect();
    prices.sort_by_key(|(packaged, _)| *packaged);
    assert_eq!(prices, vec![(false, 40.0), (true, 20.0)]);
}
