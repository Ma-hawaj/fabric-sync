//! A package item that offers "any variant of" a product family: the size is
//! chosen at the sale, and an edit can swap it.
use super::service;
use crate::{error::AppError, features::packages, list::ListParams, test_support};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

struct Shop {
    package: Uuid,
    branch: Uuid,
    family: Uuid,
    small: Uuid,
    medium: Uuid,
    large: Uuid,
    other: Uuid,
}

async fn id(db: &PgPool, sql: &str) -> Uuid {
    sqlx::query_scalar(sql).fetch_one(db).await.unwrap()
}

/// A 30.00 package of two shemaghs in any size. Small and medium follow the
/// family's 10.00; large carries its own 20.00, so 1 S + 1 L splits 10 / 20.
async fn shop(db: &PgPool) -> Shop {
    let branch = id(
        db,
        "INSERT INTO branch(name,holds_stock) VALUES('Variant shop',true) RETURNING id",
    )
    .await;
    let family = id(
        db,
        "INSERT INTO product_families(name,unit_price) VALUES('Shemagh',10) RETURNING id",
    )
    .await;
    let variant = |name: &'static str, price: Option<f64>| {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO products(name,family_id,unit_price) VALUES($1,$2,$3) RETURNING id",
        )
        .bind(name)
        .bind(family)
        .bind(price)
        .fetch_one(db)
    };
    let small = variant("Shemagh S", None).await.unwrap();
    let medium = variant("Shemagh M", None).await.unwrap();
    let large = variant("Shemagh L", Some(20.0)).await.unwrap();
    let other = id(
        db,
        "INSERT INTO products(name,unit_price) VALUES('Cap',5) RETURNING id",
    )
    .await;
    for product in [small, medium, large, other] {
        sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,10)")
            .bind(product)
            .bind(branch)
            .execute(db)
            .await
            .unwrap();
    }
    let package = id(
        db,
        "INSERT INTO packages(name,price,thobe_count) VALUES('Shemagh pair',30,0) RETURNING id",
    )
    .await;
    sqlx::query("INSERT INTO package_products(package_id,family_id,quantity) VALUES($1,$2,2)")
        .bind(package)
        .bind(family)
        .execute(db)
        .await
        .unwrap();
    Shop {
        package,
        branch,
        family,
        small,
        medium,
        large,
        other,
    }
}

fn payload(shop: &Shop, choices: Value) -> Value {
    json!({
        "expectedVatRate": 0.1, "discountUnit": "amount",
        "packages": [{
            "key": "a", "packageId": shop.package, "branchId": shop.branch,
            "choices": choices,
        }],
        "customers": []
    })
}

fn choice(shop: &Shop, product: Uuid, quantity: f64) -> Value {
    json!({ "familyId": shop.family, "productId": product, "quantity": quantity })
}

async fn stock(db: &PgPool, product: Uuid) -> f64 {
    sqlx::query_scalar("SELECT quantity::float8 FROM product_stock WHERE product_id=$1")
        .bind(product)
        .fetch_one(db)
        .await
        .unwrap()
}

/// (description, share, family) of every line on the invoice, by description.
async fn lines(db: &PgPool, invoice: Uuid) -> Vec<(String, f64, Option<Uuid>)> {
    sqlx::query_as(
        "SELECT description, line_total::float8, package_family_id FROM invoice_items
         WHERE invoice_id=$1 ORDER BY description",
    )
    .bind(invoice)
    .fetch_all(db)
    .await
    .unwrap()
}

#[sqlx::test]
async fn the_catalog_lists_a_family_item_with_its_variants(db: PgPool) {
    let shop = shop(&db).await;
    sqlx::query("UPDATE products SET is_active=false WHERE id=$1")
        .bind(shop.medium)
        .execute(&db)
        .await
        .unwrap();
    let state = test_support::state(db, None, None).await;

    let package = packages::service::get_package(&state, shop.package)
        .await
        .unwrap();
    let item = &package.products[0];
    assert_eq!((item.product_id, item.family_id), (None, Some(shop.family)));
    assert_eq!(
        (item.name.as_str(), item.unit_price),
        ("Shemagh", Some(10.0))
    );
    let variants: Vec<(&str, f64)> = item
        .variants
        .iter()
        .map(|v| (v.name.as_str(), v.unit_price))
        .collect();
    // Sizes are offered in the order they were made (S before L), not by name.
    assert_eq!(variants, vec![("Shemagh S", 10.0), ("Shemagh L", 20.0)]);

    // A package edit that leaves the contents alone keeps the family item.
    packages::service::update_package(
        &state,
        shop.package,
        packages::types::UpdatePackageInput {
            price: Some(32.0),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let page = packages::service::list_packages(&state, &ListParams::default())
        .await
        .unwrap();
    assert_eq!(page.data[0].products[0].family_id, Some(shop.family));
}

#[sqlx::test]
async fn the_chosen_sizes_are_sold_at_their_share(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;

    let input = payload(
        &shop,
        json!([
            choice(&shop, shop.small, 1.0),
            choice(&shop, shop.large, 1.0)
        ]),
    );
    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();

    assert_eq!(created.total_price, 30.0);
    assert_eq!(
        lines(&db, created.id).await,
        vec![
            ("Shemagh L".into(), 20.0, Some(shop.family)),
            ("Shemagh S".into(), 10.0, Some(shop.family)),
        ]
    );
    assert_eq!(stock(&db, shop.small).await, 9.0);
    assert_eq!(stock(&db, shop.large).await, 9.0);
    assert_eq!(stock(&db, shop.medium).await, 10.0);

    // Two of one size is one line.
    let input = payload(
        &shop,
        json!([
            choice(&shop, shop.medium, 1.0),
            choice(&shop, shop.medium, 1.0)
        ]),
    );
    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();
    assert_eq!(
        lines(&db, created.id).await,
        vec![("Shemagh M".into(), 30.0, Some(shop.family))]
    );
    assert_eq!(stock(&db, shop.medium).await, 8.0);
}

#[sqlx::test]
async fn a_family_item_needs_a_full_choice_of_its_own_variants(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let stranger = json!({ "familyId": Uuid::new_v4(), "productId": shop.small, "quantity": 2 });

    for choices in [
        json!([]),
        json!([choice(&shop, shop.small, 1.0)]),
        json!([choice(&shop, shop.small, 3.0)]),
        json!([choice(&shop, shop.other, 2.0)]),
        json!([choice(&shop, shop.small, 2.0), stranger]),
        // Variants are chosen by the piece.
        json!([
            choice(&shop, shop.small, 0.5),
            choice(&shop, shop.large, 1.5)
        ]),
    ] {
        let result = service::create_invoice(
            &state,
            serde_json::from_value(payload(&shop, choices.clone())).unwrap(),
            "staff",
        )
        .await;
        assert!(
            matches!(result, Err(AppError::BadRequest(_))),
            "{choices}: {result:?}"
        );
    }

    // A retired size can't be sold any more.
    sqlx::query("UPDATE products SET is_active=false WHERE id=$1")
        .bind(shop.small)
        .execute(&db)
        .await
        .unwrap();
    let result = service::create_invoice(
        &state,
        serde_json::from_value(payload(&shop, json!([choice(&shop, shop.small, 2.0)]))).unwrap(),
        "staff",
    )
    .await;
    assert!(matches!(result, Err(AppError::BadRequest(_))));
    assert_eq!(stock(&db, shop.small).await, 10.0);
}

#[sqlx::test]
async fn an_edit_can_swap_a_size_and_keeps_the_other_shares(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let input = payload(
        &shop,
        json!([
            choice(&shop, shop.small, 1.0),
            choice(&shop, shop.large, 1.0)
        ]),
    );
    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();
    // The catalog moves on: the package is repriced and the small retired.
    sqlx::query("UPDATE packages SET price=99 WHERE id=$1")
        .bind(shop.package)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE products SET is_active=false WHERE id=$1")
        .bind(shop.small)
        .execute(&db)
        .await
        .unwrap();

    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let package = &saved.packages[0];
    assert_eq!(package.families.len(), 1);
    assert_eq!(package.families[0].family_id, shop.family);
    // The retired small stays on offer, since this sale already holds one.
    let offered: Vec<&str> = package.families[0]
        .variants
        .iter()
        .map(|v| v.name.as_str())
        .collect();
    assert_eq!(offered, vec!["Shemagh S", "Shemagh M", "Shemagh L"]);
    assert!(package
        .products
        .iter()
        .all(|line| line.family_id == Some(shop.family)));

    // No choices: the package is kept exactly as sold.
    let mut edit = payload(&shop, json!([]));
    edit["packages"][0]["originalPackageId"] = json!(package.original_package_id);
    service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit.clone()).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();
    assert_eq!(stock(&db, shop.small).await, 9.0);
    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let original = saved.packages[0].original_package_id;

    // Small → medium: the large keeps its 20, the medium takes the rest.
    let mut edit = payload(
        &shop,
        json!([
            choice(&shop, shop.medium, 1.0),
            choice(&shop, shop.large, 1.0)
        ]),
    );
    edit["packages"][0]["originalPackageId"] = json!(original);
    let updated = service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();
    assert_eq!(updated.total_price, 30.0);
    assert_eq!(
        lines(&db, created.id).await,
        vec![
            ("Shemagh L".into(), 20.0, Some(shop.family)),
            ("Shemagh M".into(), 10.0, Some(shop.family)),
        ]
    );
    assert_eq!(stock(&db, shop.small).await, 10.0);
    assert_eq!(stock(&db, shop.medium).await, 9.0);
    assert_eq!(stock(&db, shop.large).await, 9.0);

    let history = service::invoice_history(&state, created.id).await.unwrap();
    let swapped = history.iter().any(|entry| match entry {
        super::history::InvoiceHistoryEntry::Edited { changes, .. } => changes
            .iter()
            .any(|change| change.label == "Package contents"),
        _ => false,
    });
    assert!(swapped, "the size swap is in the edit history");
}

#[sqlx::test]
async fn the_same_package_can_be_sold_twice_on_one_invoice(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let mut input = payload(&shop, json!([choice(&shop, shop.small, 2.0)]));
    let mut second = input["packages"][0].clone();
    second["key"] = json!("b");
    second["choices"] = json!([choice(&shop, shop.medium, 2.0)]);
    input["packages"].as_array_mut().unwrap().push(second);

    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();

    assert_eq!(created.total_price, 60.0);
    assert_eq!(stock(&db, shop.small).await, 8.0);
    assert_eq!(stock(&db, shop.medium).await, 8.0);
}

#[sqlx::test]
async fn a_sold_variant_moved_to_another_family_survives_an_unchanged_edit(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let input = payload(
        &shop,
        json!([
            choice(&shop, shop.small, 1.0),
            choice(&shop, shop.large, 1.0)
        ]),
    );
    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();
    // The large is moved into a family of its own after the sale.
    let elsewhere = id(
        &db,
        "INSERT INTO product_families(name,unit_price) VALUES('Big shemagh',20) RETURNING id",
    )
    .await;
    sqlx::query("UPDATE products SET family_id=$1 WHERE id=$2")
        .bind(elsewhere)
        .bind(shop.large)
        .execute(&db)
        .await
        .unwrap();

    // The edit screen still offers it under the item it was sold for...
    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let offered: Vec<Uuid> = saved.packages[0].families[0]
        .variants
        .iter()
        .map(|v| v.product_id)
        .collect();
    assert!(offered.contains(&shop.large), "{offered:?}");

    // ...and sending the same choices back saves.
    let mut edit = payload(
        &shop,
        json!([
            choice(&shop, shop.small, 1.0),
            choice(&shop, shop.large, 1.0)
        ]),
    );
    edit["packages"][0]["originalPackageId"] = json!(saved.packages[0].original_package_id);
    service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();
    assert_eq!(stock(&db, shop.large).await, 9.0);

    // A size never sold on it still has to be one of the family's own.
    let mut edit = payload(
        &shop,
        json!([
            choice(&shop, shop.small, 1.0),
            choice(&shop, shop.other, 1.0)
        ]),
    );
    edit["packages"][0]["originalPackageId"] = json!(saved.packages[0].original_package_id);
    let refused = service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit).unwrap(),
        "staff",
        true,
    )
    .await;
    assert!(
        matches!(refused, Err(AppError::BadRequest(_))),
        "{refused:?}"
    );
}

#[sqlx::test]
async fn an_any_size_item_takes_whole_pieces(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let input = |quantity: f64| -> packages::types::CreatePackageInput {
        serde_json::from_value(json!({
            "name": format!("Pack {quantity}"), "price": 10, "thobeCount": 0,
            "products": [{ "familyId": shop.family, "quantity": quantity }],
        }))
        .unwrap()
    };
    let refused = packages::service::create_package(&state, input(1.5)).await;
    assert!(
        matches!(refused, Err(AppError::BadRequest(_))),
        "{refused:?}"
    );
    packages::service::create_package(&state, input(2.0))
        .await
        .unwrap();
}

/// A second location holding ten of everything the package can use.
async fn second_branch(db: &PgPool, shop: &Shop) -> Uuid {
    let branch = id(
        db,
        "INSERT INTO branch(name,holds_stock) VALUES('Second shop',true) RETURNING id",
    )
    .await;
    for product in [shop.small, shop.medium, shop.large, shop.other] {
        sqlx::query("INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,10)")
            .bind(product)
            .bind(branch)
            .execute(db)
            .await
            .unwrap();
    }
    branch
}

fn choice_from(shop: &Shop, product: Uuid, quantity: f64, branch: Uuid) -> Value {
    let mut choice = choice(shop, product, quantity);
    choice["branchId"] = json!(branch);
    choice
}

async fn stock_at(db: &PgPool, product: Uuid, branch: Uuid) -> f64 {
    sqlx::query_scalar(
        "SELECT quantity::float8 FROM product_stock WHERE product_id=$1 AND branch_id=$2",
    )
    .bind(product)
    .bind(branch)
    .fetch_one(db)
    .await
    .unwrap()
}

/// (description, quantity, share) of every line at a location.
async fn lines_at(db: &PgPool, invoice: Uuid, branch: Uuid) -> Vec<(String, f64, f64)> {
    sqlx::query_as(
        "SELECT description, quantity::float8, line_total::float8 FROM invoice_items
         WHERE invoice_id=$1 AND branch_id=$2 ORDER BY description",
    )
    .bind(invoice)
    .bind(branch)
    .fetch_all(db)
    .await
    .unwrap()
}

#[sqlx::test]
async fn each_packaged_product_comes_off_its_own_location(db: PgPool) {
    let shop = shop(&db).await;
    let second = second_branch(&db, &shop).await;
    sqlx::query("INSERT INTO package_products(package_id,product_id,quantity) VALUES($1,$2,1)")
        .bind(shop.package)
        .bind(shop.other)
        .execute(&db)
        .await
        .unwrap();
    let state = test_support::state(db.clone(), None, None).await;
    // One small from each location; the cap from the second. No location on
    // the package itself.
    let mut input = payload(
        &shop,
        json!([
            choice_from(&shop, shop.small, 1.0, shop.branch),
            choice_from(&shop, shop.small, 1.0, second)
        ]),
    );
    input["packages"][0]["branchId"] = Value::Null;
    input["packages"][0]["products"] = json!([{ "productId": shop.other, "branchId": second }]);
    let created = service::create_invoice(
        &state,
        serde_json::from_value(input.clone()).unwrap(),
        "staff",
    )
    .await
    .unwrap();

    // 30.00 over 10 + 10 + 5 of list value.
    assert_eq!(created.total_price, 30.0);
    assert_eq!(
        lines_at(&db, created.id, shop.branch).await,
        vec![("Shemagh S".into(), 1.0, 12.0)]
    );
    assert_eq!(
        lines_at(&db, created.id, second).await,
        vec![("Cap".into(), 1.0, 6.0), ("Shemagh S".into(), 1.0, 12.0)]
    );
    assert_eq!(stock_at(&db, shop.small, shop.branch).await, 9.0);
    assert_eq!(stock_at(&db, shop.small, second).await, 9.0);
    assert_eq!(stock_at(&db, shop.other, shop.branch).await, 10.0);
    assert_eq!(stock_at(&db, shop.other, second).await, 9.0);

    // The edit screen gets each line's own location back.
    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let mut places: Vec<_> = saved.packages[0]
        .products
        .iter()
        .map(|line| (line.name.as_str(), line.branch_name.as_deref().unwrap()))
        .collect();
    places.sort();
    assert_eq!(
        places,
        vec![
            ("Cap", "Second shop"),
            ("Shemagh S", "Second shop"),
            ("Shemagh S", "Variant shop"),
        ]
    );

    // A product with no location, or one the package doesn't hold, is refused.
    let mut unplaced = input.clone();
    unplaced["packages"][0]["products"] = json!([]);
    let mut stranger = input;
    stranger["packages"][0]["products"] = json!([{ "productId": shop.large, "branchId": second }]);
    for input in [unplaced, stranger] {
        let refused =
            service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff").await;
        assert!(
            matches!(refused, Err(AppError::BadRequest(_))),
            "{refused:?}"
        );
    }
}

#[sqlx::test]
async fn moving_a_packaged_product_keeps_its_share_and_returns_its_stock(db: PgPool) {
    let shop = shop(&db).await;
    let second = second_branch(&db, &shop).await;
    let state = test_support::state(db.clone(), None, None).await;
    let input = payload(
        &shop,
        json!([
            choice_from(&shop, shop.small, 1.0, shop.branch),
            choice_from(&shop, shop.large, 1.0, second)
        ]),
    );
    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();
    // Repriced since, so a fresh split would no longer be 10 / 20.
    sqlx::query("UPDATE products SET unit_price=80 WHERE id=$1")
        .bind(shop.small)
        .execute(&db)
        .await
        .unwrap();

    // Kept with no choices and no location: every line stays where it was.
    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let mut edit = payload(&shop, json!([]));
    edit["packages"][0]["branchId"] = Value::Null;
    edit["packages"][0]["originalPackageId"] = json!(saved.packages[0].original_package_id);
    service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit.clone()).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();
    assert_eq!(stock_at(&db, shop.small, shop.branch).await, 9.0);
    assert_eq!(stock_at(&db, shop.large, second).await, 9.0);

    // Small moves to the second location.
    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    edit["packages"][0]["originalPackageId"] = json!(saved.packages[0].original_package_id);
    edit["packages"][0]["choices"] = json!([
        choice_from(&shop, shop.small, 1.0, second),
        choice_from(&shop, shop.large, 1.0, second)
    ]);
    service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(edit).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();
    assert_eq!(
        lines_at(&db, created.id, second).await,
        vec![
            ("Shemagh L".into(), 1.0, 20.0),
            ("Shemagh S".into(), 1.0, 10.0)
        ]
    );
    assert_eq!(stock_at(&db, shop.small, shop.branch).await, 10.0);
    assert_eq!(stock_at(&db, shop.small, second).await, 9.0);

    let history = service::invoice_history(&state, created.id).await.unwrap();
    let labels: Vec<&str> = history
        .iter()
        .filter_map(|entry| match entry {
            super::history::InvoiceHistoryEntry::Edited { changes, .. } => Some(changes),
            _ => None,
        })
        .flatten()
        .map(|change| change.label.as_str())
        .collect();
    assert_eq!(labels, vec!["Shemagh S location"]);
}

/// The shop's package holding instead two pieces of "Cap or any Shemagh",
/// created through the catalog. Returns the choice's id.
async fn offer_a_choice(state: &crate::state::AppState, shop: &Shop) -> Uuid {
    let contents = json!({
        "products": [{
            "options": [{ "productId": shop.other }, { "familyId": shop.family }],
            "quantity": 2,
        }],
    });
    let package = packages::service::update_package(
        state,
        shop.package,
        serde_json::from_value(contents).unwrap(),
    )
    .await
    .unwrap();
    package.products[0].id
}

fn pick(choice: Uuid, product: Uuid, quantity: f64) -> Value {
    json!({ "choiceId": choice, "productId": product, "quantity": quantity })
}

#[sqlx::test]
async fn the_catalog_lists_a_choice_with_everything_it_covers(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db, None, None).await;
    let choice = offer_a_choice(&state, &shop).await;

    let package = packages::service::get_package(&state, shop.package)
        .await
        .unwrap();
    let item = &package.products[0];
    assert_eq!(item.name, "Cap or Shemagh (any size)");
    assert_eq!((item.product_id, item.family_id), (None, None));
    let options: Vec<_> = item
        .options
        .iter()
        .map(|o| (o.product_id, o.family_id))
        .collect();
    assert_eq!(
        options,
        vec![(Some(shop.other), None), (None, Some(shop.family))]
    );
    let offered: Vec<&str> = item.variants.iter().map(|v| v.name.as_str()).collect();
    assert_eq!(offered, vec!["Cap", "Shemagh S", "Shemagh M", "Shemagh L"]);

    // Saving the same contents at a new price keeps the choice's id, so an
    // invoice form already open can still be saved.
    let mut same = json!({ "price": 31 });
    same["products"] = json!([{
        "options": [{ "productId": shop.other }, { "familyId": shop.family }],
        "quantity": 2,
    }]);
    let updated = packages::service::update_package(
        &state,
        shop.package,
        serde_json::from_value(same).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(updated.price, 31.0);
    assert_eq!(updated.products[0].id, choice);
}

#[sqlx::test]
async fn a_choice_is_sold_as_the_products_picked(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let choice = offer_a_choice(&state, &shop).await;
    let sell = |choices: Value| {
        let input = serde_json::from_value(payload(&shop, choices)).unwrap();
        service::create_invoice(&state, input, "staff")
    };
    let stranger = id(
        &db,
        "INSERT INTO products(name,unit_price) VALUES('Socks',2) RETURNING id",
    )
    .await;

    for choices in [
        json!([]),
        json!([pick(choice, shop.other, 1.0)]),
        json!([pick(choice, stranger, 2.0)]),
        json!([pick(Uuid::new_v4(), shop.other, 2.0)]),
        json!([{ "productId": shop.other, "quantity": 2 }]),
        json!([{
            "choiceId": choice, "familyId": shop.family, "productId": shop.small, "quantity": 2,
        }]),
    ] {
        let result = sell(choices.clone()).await;
        assert!(
            matches!(result, Err(AppError::BadRequest(_))),
            "{choices}: {result:?}"
        );
    }

    // One of each option; the fixed price splits by list value, 5 to 10.
    let created = sell(json!([
        pick(choice, shop.other, 1.0),
        pick(choice, shop.small, 1.0)
    ]))
    .await
    .unwrap();
    assert_eq!(created.total_price, 30.0);
    assert_eq!(
        lines(&db, created.id).await,
        vec![("Cap".into(), 10.0, None), ("Shemagh S".into(), 20.0, None),]
    );
    assert_eq!(stock(&db, shop.other).await, 9.0);
    assert_eq!(stock(&db, shop.small).await, 9.0);

    // A retired product can't be picked any more.
    sqlx::query("UPDATE products SET is_active=false WHERE id=$1")
        .bind(shop.other)
        .execute(&db)
        .await
        .unwrap();
    let retired = sell(json!([pick(choice, shop.other, 2.0)])).await;
    assert!(matches!(retired, Err(AppError::BadRequest(_))));
}

#[sqlx::test]
async fn an_edit_swaps_a_pick_among_the_options_as_sold(db: PgPool) {
    let shop = shop(&db).await;
    let state = test_support::state(db.clone(), None, None).await;
    let choice = offer_a_choice(&state, &shop).await;
    let input = payload(
        &shop,
        json!([pick(choice, shop.other, 1.0), pick(choice, shop.small, 1.0)]),
    );
    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();
    // The catalog package drops the choice; the sale keeps its own options.
    let socks = id(
        &db,
        "INSERT INTO products(name,unit_price) VALUES('Socks',2) RETURNING id",
    )
    .await;
    packages::service::update_package(
        &state,
        shop.package,
        serde_json::from_value(json!({ "products": [{ "productId": socks, "quantity": 1 }] }))
            .unwrap(),
    )
    .await
    .unwrap();

    let edit = |choices: Value| async {
        let saved = service::get_invoice_for_edit(&state, created.id)
            .await
            .unwrap();
        let package = &saved.packages[0];
        assert!(package.families.is_empty());
        assert_eq!(package.choices.len(), 1);
        assert_eq!(package.choices[0].choice_id, choice);
        assert_eq!(package.choices[0].name, "Cap or Shemagh (any size)");
        assert_eq!(package.choices[0].variants.len(), 4);
        assert!(package.products.iter().all(|l| l.choice_id == Some(choice)));
        let mut input = payload(&shop, choices);
        input["packages"][0]["originalPackageId"] = json!(package.original_package_id);
        let input = serde_json::from_value(input).unwrap();
        service::update_invoice(&state, created.id, input, "staff", true).await
    };

    // No picks sent: kept exactly as sold.
    edit(json!([])).await.unwrap();
    assert_eq!(stock(&db, shop.other).await, 9.0);

    // Cap → large; the small keeps its 20.
    edit(json!([
        pick(choice, shop.small, 1.0),
        pick(choice, shop.large, 1.0)
    ]))
    .await
    .unwrap();
    assert_eq!(
        lines(&db, created.id).await,
        vec![
            ("Shemagh L".into(), 10.0, None),
            ("Shemagh S".into(), 20.0, None),
        ]
    );
    assert_eq!(stock(&db, shop.other).await, 10.0);
    assert_eq!(stock(&db, shop.large).await, 9.0);

    // And back to the cap, an option no line on the invoice holds any more.
    edit(json!([
        pick(choice, shop.small, 1.0),
        pick(choice, shop.other, 1.0)
    ]))
    .await
    .unwrap();
    assert_eq!(stock(&db, shop.other).await, 9.0);

    let refused = edit(json!([pick(choice, socks, 2.0)])).await;
    assert!(matches!(refused, Err(AppError::BadRequest(_))));
}

#[sqlx::test]
async fn each_piece_of_a_choice_comes_off_its_own_location(db: PgPool) {
    let shop = shop(&db).await;
    let second = second_branch(&db, &shop).await;
    let state = test_support::state(db.clone(), None, None).await;
    let choice = offer_a_choice(&state, &shop).await;
    let from = |branch: Uuid| {
        let mut pick = pick(choice, shop.other, 1.0);
        pick["branchId"] = json!(branch);
        pick
    };
    let input = payload(&shop, json!([from(shop.branch), from(second)]));
    let created = service::create_invoice(&state, serde_json::from_value(input).unwrap(), "staff")
        .await
        .unwrap();
    assert_eq!(stock_at(&db, shop.other, shop.branch).await, 9.0);
    assert_eq!(stock_at(&db, shop.other, second).await, 9.0);

    // Moving both pieces to one location keeps the choice and its money.
    let saved = service::get_invoice_for_edit(&state, created.id)
        .await
        .unwrap();
    let mut pair = from(second);
    pair["quantity"] = json!(2);
    let mut input = payload(&shop, json!([pair]));
    input["packages"][0]["originalPackageId"] = json!(saved.packages[0].original_package_id);
    service::update_invoice(
        &state,
        created.id,
        serde_json::from_value(input).unwrap(),
        "staff",
        true,
    )
    .await
    .unwrap();
    assert_eq!(
        lines_at(&db, created.id, second).await,
        vec![("Cap".into(), 2.0, 30.0)]
    );
    assert_eq!(stock_at(&db, shop.other, shop.branch).await, 10.0);
    assert_eq!(stock_at(&db, shop.other, second).await, 8.0);
}
