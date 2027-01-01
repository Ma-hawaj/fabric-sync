//! Database tests for stocktakes: counts are saved and replaced as they are
//! entered, several people can count one draft, and confirm applies each
//! count as of when it was taken — leaving the ledger summing to stock.
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use super::{service, types::ItemKind};
use crate::{
    error::AppError,
    features::{
        invoices::service as invoices, materials::service as materials,
        products::service as products,
    },
    list::{parse, ListParams, RawListParams},
    state::AppState,
    stock_ledger::Actor,
    test_support,
};

fn huda() -> Actor {
    Actor {
        id: Some("user-7".into()),
        name: Some("Huda".into()),
    }
}

fn salim() -> Actor {
    Actor {
        id: Some("user-9".into()),
        name: Some("Salim".into()),
    }
}

fn params(value: serde_json::Value) -> ListParams {
    let raw: RawListParams = serde_json::from_value(value).unwrap();
    parse(raw).unwrap()
}

fn filter(id: &str, value: serde_json::Value, variant: &str, operator: &str) -> ListParams {
    params(json!({
        "filters": json!([{ "id": id, "value": value, "variant": variant, "operator": operator }])
            .to_string(),
    }))
}

async fn branch(pool: &PgPool, name: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO branch(name, receives_orders, holds_stock, produces_orders)
        VALUES ($1, true, true, true) RETURNING id",
    )
    .bind(name)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn quantity(pool: &PgPool, kind: ItemKind, item: Uuid, location: Uuid) -> Option<f64> {
    let (table, column) = match kind {
        ItemKind::Material => ("material_stock", "material_id"),
        ItemKind::Product => ("product_stock", "product_id"),
    };
    sqlx::query_scalar(&format!(
        "SELECT quantity::float8 FROM {table} WHERE {column} = $1 AND branch_id = $2"
    ))
    .bind(item)
    .bind(location)
    .fetch_optional(pool)
    .await
    .unwrap()
}

#[derive(Debug, sqlx::FromRow)]
struct Movement {
    material_id: Option<Uuid>,
    product_id: Option<Uuid>,
    quantity_change: f64,
    balance: f64,
    actor_name: Option<String>,
    note: Option<String>,
}

/// The movements a stocktake wrote, in item order.
async fn stocktake_movements(pool: &PgPool, stocktake: Uuid) -> Vec<Movement> {
    sqlx::query_as(
        "SELECT material_id, product_id, quantity_change::float8 AS quantity_change,
            balance::float8 AS balance, actor_name, note
        FROM stock_movements WHERE stocktake_id = $1 AND reason = 'stocktake'
        ORDER BY material_id NULLS LAST, product_id",
    )
    .bind(stocktake)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Every stock row whose ledger does not sum to its quantity, or whose latest
/// movement's balance is not its quantity. Empty means the ledger is whole.
async fn ledger_mismatches(pool: &PgPool) -> Vec<(Uuid, Uuid, f64, f64)> {
    sqlx::query_as(
        r#"
        WITH stock AS (
            SELECT material_id AS item_id, branch_id, quantity FROM material_stock
            UNION ALL
            SELECT product_id, branch_id, quantity FROM product_stock
        ), ledger AS (
            SELECT COALESCE(material_id, product_id) AS item_id, branch_id,
                sum(quantity_change) AS total,
                (array_agg(balance ORDER BY created_at DESC, id DESC))[1] AS last_balance
            FROM stock_movements GROUP BY 1, 2
        )
        SELECT s.item_id, s.branch_id, s.quantity::float8, COALESCE(l.total, 0)::float8
        FROM stock s
        LEFT JOIN ledger l USING (item_id, branch_id)
        WHERE s.quantity <> COALESCE(l.total, 0)
            OR (l.item_id IS NOT NULL AND l.last_balance <> s.quantity)
        "#,
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

struct Fixture {
    state: AppState,
    shop: Uuid,
    store: Uuid,
    /// 20 m at the shop.
    linen: Uuid,
    /// 8 m at the shop.
    cotton: Uuid,
    /// 10 at the shop, none recorded at the store.
    cufflinks: Uuid,
}

async fn fixture(pool: &PgPool) -> Fixture {
    let state = test_support::state(pool.clone(), None, None).await;
    crate::seed::run_reference_data(pool).await.unwrap();
    let shop = branch(pool, "Shop").await;
    let store = branch(pool, "Store").await;
    let material = |name: &str, quantity: f64| {
        let state = state.clone();
        let name = name.to_owned();
        async move {
            materials::create_material(
                &state,
                serde_json::from_value(json!({
                    "name": name, "unit": "meters",
                    "juniorPrice": 10, "normalPrice": 20, "largePrice": 30,
                    "entries": [{ "locationId": shop, "quantity": quantity }],
                }))
                .unwrap(),
                &huda(),
            )
            .await
            .unwrap()
            .id
        }
    };
    let linen = material("Linen", 20.0).await;
    let cotton = material("Cotton", 8.0).await;
    let cufflinks = products::create_product(
        &state,
        serde_json::from_value(json!({
            "name": "Cufflinks", "unitPrice": 5,
            "entries": [{ "locationId": shop, "quantity": 10 }],
        }))
        .unwrap(),
        &huda(),
    )
    .await
    .unwrap()
    .id;
    Fixture {
        state,
        shop,
        store,
        linen,
        cotton,
        cufflinks,
    }
}

/// Sells fabric and cufflinks off the shop's shelves.
async fn sell(f: &Fixture, linen: f64, cufflinks: f64) {
    let mut payload = json!({ "expectedVatRate": 0.1, "discountUnit": "amount" });
    if linen > 0.0 {
        payload["materials"] = json!([{ "materialId": f.linen, "branchId": f.shop,
            "quantity": linen, "lineTotal": linen * 11.0 }]);
    }
    if cufflinks > 0.0 {
        payload["products"] = json!([{ "productId": f.cufflinks, "branchId": f.shop,
            "quantity": cufflinks, "unitPrice": 5.0 }]);
    }
    invoices::create_invoice(&f.state, serde_json::from_value(payload).unwrap(), &salim())
        .await
        .unwrap();
}

async fn start(f: &Fixture, location: Uuid) -> Uuid {
    service::start_stocktake(
        &f.state,
        serde_json::from_value(json!({ "locationId": location, "note": "Year end" })).unwrap(),
        &huda(),
    )
    .await
    .unwrap()
    .id
}

async fn count(
    f: &Fixture,
    stocktake: Uuid,
    kind: ItemKind,
    item: Uuid,
    counted: f64,
    actor: &Actor,
) -> Result<super::types::SheetRow, AppError> {
    service::save_count(
        &f.state,
        stocktake,
        serde_json::from_value(json!({
            "itemKind": kind, "itemId": item, "countedQuantity": counted,
        }))
        .unwrap(),
        actor,
    )
    .await
}

async fn confirm(f: &Fixture, stocktake: Uuid) -> Result<super::types::Stocktake, AppError> {
    service::confirm_stocktake(&f.state, stocktake, Default::default(), &salim()).await
}

#[sqlx::test]
async fn counts_are_saved_and_a_recount_replaces_the_line(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;

    let started = service::get_stocktake(&f.state, id).await.unwrap();
    assert_eq!(started.status, "open");
    assert_eq!(started.started_by_name.as_deref(), Some("Huda"));
    // Two materials and one active product.
    assert_eq!((started.sheet_items, started.counted_items), (3, 0));

    let row = count(&f, id, ItemKind::Material, f.linen, 18.0, &huda())
        .await
        .unwrap();
    assert_eq!(row.counted_quantity, Some(18.0));
    assert_eq!(row.system_at_count, Some(20.0));
    assert_eq!(row.variance, Some(-2.0));
    assert_eq!(row.count_status, "short");
    assert_eq!(row.counted_by_name.as_deref(), Some("Huda"));

    let first_counted_at = row.counted_at.unwrap();
    let first_version = row.line_version.unwrap();
    let row = count(&f, id, ItemKind::Material, f.linen, 20.0, &huda())
        .await
        .unwrap();
    assert_eq!(row.count_status, "match");
    assert!(row.counted_at.unwrap() > first_counted_at);
    // Every save takes a newer version, and the sheet reports it.
    let second_version = row.line_version.unwrap();
    assert!(second_version > first_version);

    let lines: i64 =
        sqlx::query_scalar("SELECT count(*) FROM stocktake_lines WHERE stocktake_id = $1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(lines, 1);
    let progress = service::get_stocktake(&f.state, id).await.unwrap();
    assert_eq!((progress.counted_items, progress.variance_items), (1, 0));

    // Clearing a count takes it off the sheet again, under a newer version
    // still, so a client can tell a later clear from a never-counted item.
    let cleared_version = service::clear_count(&f.state, id, ItemKind::Material, f.linen)
        .await
        .unwrap()
        .line_version;
    assert!(cleared_version > second_version);
    let cleared = service::list_sheet(
        &f.state,
        id,
        filter("itemId", json!(f.linen.to_string()), "select", "eq"),
    )
    .await
    .unwrap();
    assert_eq!(cleared.data[0].count_status, "uncounted");
    assert_eq!(cleared.data[0].counted_quantity, None);
    assert_eq!(cleared.data[0].line_version, Some(cleared_version));

    // Bad quantities and unknown items are refused.
    assert!(matches!(
        count(&f, id, ItemKind::Material, f.linen, -1.0, &huda()).await,
        Err(AppError::BadRequest(_))
    ));
    assert!(matches!(
        count(&f, id, ItemKind::Product, Uuid::new_v4(), 1.0, &huda()).await,
        Err(AppError::BadRequest(_))
    ));
}

#[sqlx::test]
async fn several_people_count_one_draft(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;

    count(&f, id, ItemKind::Material, f.linen, 19.0, &huda())
        .await
        .unwrap();
    count(&f, id, ItemKind::Product, f.cufflinks, 10.0, &salim())
        .await
        .unwrap();
    // Salim recounts Huda's line: the line is now his.
    let recount = count(&f, id, ItemKind::Material, f.linen, 19.5, &salim())
        .await
        .unwrap();
    assert_eq!(recount.counted_by_name.as_deref(), Some("Salim"));

    let page = service::list_sheet(
        &f.state,
        id,
        filter("countedByName", json!("Salim"), "text", "iLike"),
    )
    .await
    .unwrap();
    assert_eq!(page.total, 2);
    let progress = service::get_stocktake(&f.state, id).await.unwrap();
    assert_eq!((progress.counted_items, progress.variance_items), (2, 1));
}

#[sqlx::test]
async fn the_sheet_is_paged_filtered_and_scoped_to_its_stocktake(pool: PgPool) {
    let f = fixture(&pool).await;
    let shop = start(&f, f.shop).await;
    let store = start(&f, f.store).await;
    count(&f, shop, ItemKind::Material, f.linen, 18.0, &huda())
        .await
        .unwrap();
    count(&f, shop, ItemKind::Material, f.cotton, 9.0, &huda())
        .await
        .unwrap();

    let all = service::list_sheet(&f.state, shop, params(json!({ "perPage": 2 })))
        .await
        .unwrap();
    assert_eq!((all.total, all.data.len(), all.page_count), (3, 2, 2));

    let sheet = |p| service::list_sheet(&f.state, shop, p);
    let uncounted = sheet(filter("counted", json!("false"), "boolean", "eq"))
        .await
        .unwrap();
    assert_eq!(uncounted.total, 1);
    assert_eq!(uncounted.data[0].item_id, f.cufflinks);
    let short = sheet(filter(
        "countStatus",
        json!(["short"]),
        "multiSelect",
        "inArray",
    ))
    .await
    .unwrap();
    assert_eq!(
        short.data.iter().map(|r| r.item_id).collect::<Vec<_>>(),
        [f.linen]
    );
    let over = sheet(filter("variance", json!(["0.5", ""]), "range", "isBetween"))
        .await
        .unwrap();
    assert_eq!(
        over.data.iter().map(|r| r.item_id).collect::<Vec<_>>(),
        [f.cotton]
    );
    let search = sheet(filter("name", json!("cuff"), "text", "iLike"))
        .await
        .unwrap();
    assert_eq!(search.total, 1);

    // The store's sheet lists the same items, none counted, and the
    // cufflinks with no stock row there at all.
    let store_sheet = service::list_sheet(&f.state, store, params(json!({})))
        .await
        .unwrap();
    assert_eq!(store_sheet.total, 3);
    assert!(store_sheet
        .data
        .iter()
        .all(|r| r.count_status == "uncounted"));
    assert!(store_sheet.data.iter().all(|r| !r.stocked));

    let unknown = service::list_sheet(&f.state, Uuid::new_v4(), params(json!({}))).await;
    assert!(matches!(unknown, Err(AppError::NotFound(_))));
}

#[sqlx::test]
async fn confirm_applies_each_count_as_of_when_it_was_taken(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;

    // Monday: a sale before the count is already reflected in it.
    sell(&f, 2.0, 0.0).await;
    let row = count(&f, id, ItemKind::Material, f.linen, 16.0, &huda())
        .await
        .unwrap();
    assert_eq!(row.system_at_count, Some(18.0));
    count(&f, id, ItemKind::Product, f.cufflinks, 7.0, &huda())
        .await
        .unwrap();
    // Tuesday: trading carries on after those items were counted.
    sell(&f, 3.0, 1.0).await;
    materials::add_stock(
        &f.state,
        f.linen,
        serde_json::from_value(json!({ "entries": [{ "locationId": f.shop, "quantity": 5 }] }))
            .unwrap(),
        &huda(),
    )
    .await
    .unwrap();
    // Wednesday: cufflinks never recorded at the store turn up there.
    let store = start(&f, f.store).await;
    count(&f, store, ItemKind::Product, f.cufflinks, 4.0, &salim())
        .await
        .unwrap();
    assert_eq!(
        quantity(&pool, ItemKind::Product, f.cufflinks, f.store).await,
        None
    );

    let confirmed = confirm(&f, id).await.unwrap();
    assert_eq!(confirmed.status, "confirmed");
    assert_eq!(confirmed.closed_by_name.as_deref(), Some("Salim"));
    assert_eq!(confirmed.adjusted_lines, Some(2));
    assert_eq!((confirmed.sheet_items, confirmed.counted_items), (3, 2));

    // Linen: counted 16, then -3 sold and +5 received = 18 (not the 16
    // counted, and not the 20 the system held). Cufflinks: 7 - 1 = 6.
    assert_eq!(
        quantity(&pool, ItemKind::Material, f.linen, f.shop).await,
        Some(18.0)
    );
    assert_eq!(
        quantity(&pool, ItemKind::Product, f.cufflinks, f.shop).await,
        Some(6.0)
    );
    // The cotton was never counted, so it is untouched.
    assert_eq!(
        quantity(&pool, ItemKind::Material, f.cotton, f.shop).await,
        Some(8.0)
    );

    let written = stocktake_movements(&pool, id).await;
    assert_eq!(written.len(), 2);
    let linen = written
        .iter()
        .find(|m| m.material_id == Some(f.linen))
        .unwrap();
    // The system held 20 - 2 - 3 + 5 = 20; the count says 18.
    assert_eq!((linen.quantity_change, linen.balance), (-2.0, 18.0));
    assert_eq!(linen.actor_name.as_deref(), Some("Salim"));
    assert_eq!(linen.note.as_deref(), Some("Year end"));
    let cufflinks = written
        .iter()
        .find(|m| m.product_id == Some(f.cufflinks))
        .unwrap();
    assert_eq!((cufflinks.quantity_change, cufflinks.balance), (-3.0, 6.0));

    // Each line records what confirm found and did.
    let lines: Vec<(Option<Uuid>, f64, f64)> = sqlx::query_as(
        "SELECT material_id, movements_after::float8, adjustment::float8
        FROM stocktake_lines WHERE stocktake_id = $1 ORDER BY material_id NULLS LAST",
    )
    .bind(id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(lines, [(Some(f.linen), 2.0, -2.0), (None, -1.0, -3.0)]);

    // The store's count creates the stock row it found.
    confirm(&f, store).await.unwrap();
    assert_eq!(
        quantity(&pool, ItemKind::Product, f.cufflinks, f.store).await,
        Some(4.0)
    );
    let found = stocktake_movements(&pool, store).await;
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].quantity_change, found[0].balance), (4.0, 4.0));

    // A confirmed stocktake takes no more counts and can't be confirmed again.
    assert!(matches!(
        count(&f, id, ItemKind::Material, f.cotton, 1.0, &huda()).await,
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(confirm(&f, id).await, Err(AppError::Conflict(_))));

    assert!(ledger_mismatches(&pool).await.is_empty());
    // Every movement the stocktakes wrote is shown as one on the history page.
    let reasons: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT reason FROM stock_movements WHERE stocktake_id IS NOT NULL",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(reasons, ["stocktake"]);
}

#[sqlx::test]
async fn matching_counts_write_no_movement(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;
    count(&f, id, ItemKind::Material, f.linen, 20.0, &huda())
        .await
        .unwrap();
    // Counted short, but the sale after the count accounts for exactly the
    // difference: still nothing to write.
    count(&f, id, ItemKind::Product, f.cufflinks, 10.0, &huda())
        .await
        .unwrap();
    sell(&f, 0.0, 2.0).await;
    // Counted exactly.
    count(&f, id, ItemKind::Material, f.cotton, 8.0, &huda())
        .await
        .unwrap();
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_movements")
        .fetch_one(&pool)
        .await
        .unwrap();

    let confirmed = confirm(&f, id).await.unwrap();
    assert_eq!(confirmed.adjusted_lines, Some(0));
    assert!(stocktake_movements(&pool, id).await.is_empty());
    let after: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_movements")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after);
    assert_eq!(
        quantity(&pool, ItemKind::Product, f.cufflinks, f.shop).await,
        Some(8.0)
    );
    let adjustments: Vec<f64> = sqlx::query_scalar(
        "SELECT adjustment::float8 FROM stocktake_lines WHERE stocktake_id = $1",
    )
    .bind(id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(adjustments, [0.0, 0.0, 0.0]);

    // A zero count of an item with no stock row creates no row.
    let store = start(&f, f.store).await;
    count(&f, store, ItemKind::Material, f.linen, 0.0, &huda())
        .await
        .unwrap();
    confirm(&f, store).await.unwrap();
    assert_eq!(
        quantity(&pool, ItemKind::Material, f.linen, f.store).await,
        None
    );
    assert!(ledger_mismatches(&pool).await.is_empty());
}

#[sqlx::test]
async fn a_count_overtaken_by_sales_must_be_recounted(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;
    count(&f, id, ItemKind::Product, f.cufflinks, 1.0, &huda())
        .await
        .unwrap();
    // Three sold after only one was counted: the count can't have been right.
    sell(&f, 0.0, 3.0).await;
    match confirm(&f, id).await {
        Err(AppError::Conflict(message)) => {
            assert!(message.starts_with("Recount Cufflinks:"), "{message}")
        }
        other => panic!("expected a recount conflict, got {other:?}"),
    }
    let preview = service::preview_stocktake(&f.state, id).await.unwrap();
    assert_eq!(preview.recount_items, ["Cufflinks"]);
    // Nothing was written and the draft is still open.
    assert!(stocktake_movements(&pool, id).await.is_empty());
    assert_eq!(
        service::get_stocktake(&f.state, id).await.unwrap().status,
        "open"
    );

    count(&f, id, ItemKind::Product, f.cufflinks, 6.0, &huda())
        .await
        .unwrap();
    confirm(&f, id).await.unwrap();
    assert_eq!(
        quantity(&pool, ItemKind::Product, f.cufflinks, f.shop).await,
        Some(6.0)
    );
    assert!(ledger_mismatches(&pool).await.is_empty());
}

#[sqlx::test]
async fn abandoning_a_draft_writes_nothing(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;
    count(&f, id, ItemKind::Material, f.linen, 3.0, &huda())
        .await
        .unwrap();
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_movements")
        .fetch_one(&pool)
        .await
        .unwrap();

    let abandoned = service::abandon_stocktake(
        &f.state,
        id,
        serde_json::from_value(json!({ "note": "Counted the wrong shelf" })).unwrap(),
        &salim(),
    )
    .await
    .unwrap();
    assert_eq!(abandoned.status, "abandoned");
    assert_eq!(abandoned.note.as_deref(), Some("Counted the wrong shelf"));
    assert_eq!(abandoned.closed_by_name.as_deref(), Some("Salim"));
    assert_eq!(abandoned.counted_items, 1);

    let after: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_movements")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after);
    assert_eq!(
        quantity(&pool, ItemKind::Material, f.linen, f.shop).await,
        Some(20.0)
    );
    assert!(matches!(confirm(&f, id).await, Err(AppError::Conflict(_))));
    assert!(matches!(
        count(&f, id, ItemKind::Material, f.linen, 4.0, &huda()).await,
        Err(AppError::Conflict(_))
    ));
}

#[sqlx::test]
async fn a_location_has_one_open_draft_at_a_time(pool: PgPool) {
    let f = fixture(&pool).await;
    let first = start(&f, f.shop).await;
    let second = service::start_stocktake(
        &f.state,
        serde_json::from_value(json!({ "locationId": f.shop })).unwrap(),
        &salim(),
    )
    .await;
    assert!(matches!(second, Err(AppError::Conflict(_))));
    // Another location is free to start its own.
    start(&f, f.store).await;
    // The index is the rule, not the service's check.
    let direct = sqlx::query("INSERT INTO stocktakes (branch_id) VALUES ($1)")
        .bind(f.shop)
        .execute(&pool)
        .await;
    assert!(direct.is_err());

    // Confirming an empty draft is refused; abandoning it frees the location.
    assert!(matches!(
        confirm(&f, first).await,
        Err(AppError::BadRequest(_))
    ));
    service::abandon_stocktake(&f.state, first, Default::default(), &huda())
        .await
        .unwrap();
    let next = start(&f, f.shop).await;
    assert_ne!(next, first);

    let open = service::list_stocktakes(
        &f.state,
        &filter("status", json!(["open"]), "multiSelect", "inArray"),
    )
    .await
    .unwrap();
    assert_eq!(open.total, 2);

    // A location that doesn't hold stock can't be counted.
    let counter: Uuid = sqlx::query_scalar(
        "INSERT INTO branch(name, receives_orders, holds_stock) VALUES ('Counter', true, false)
        RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let refused = service::start_stocktake(
        &f.state,
        serde_json::from_value(json!({ "locationId": counter })).unwrap(),
        &huda(),
    )
    .await;
    assert!(matches!(refused, Err(AppError::BadRequest(_))));
}

#[sqlx::test]
async fn a_count_waits_for_a_stock_write_in_flight(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;

    // A sale's stock write, not yet committed.
    let mut sale = pool.begin().await.unwrap();
    sqlx::query(
        "UPDATE material_stock SET quantity = quantity - 1 WHERE material_id = $1 AND branch_id = $2",
    )
    .bind(f.linen)
    .bind(f.shop)
    .execute(&mut *sale)
    .await
    .unwrap();

    let state = f.state.clone();
    let linen = f.linen;
    let counting = tokio::spawn(async move {
        service::save_count(
            &state,
            id,
            serde_json::from_value(json!({
                "itemKind": "material", "itemId": linen, "countedQuantity": 19,
            }))
            .unwrap(),
            &huda(),
        )
        .await
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(!counting.is_finished(), "the count must wait for the write");
    sale.commit().await.unwrap();
    let row = counting.await.unwrap().unwrap();
    // The count saw the write, and the write's movement is before the count,
    // so confirm doesn't apply it a second time.
    assert_eq!(row.system_at_count, Some(19.0));
    assert_eq!(row.count_status, "match");
    confirm(&f, id).await.unwrap();
    assert_eq!(
        quantity(&pool, ItemKind::Material, f.linen, f.shop).await,
        Some(19.0)
    );
    assert!(stocktake_movements(&pool, id).await.is_empty());
    assert!(ledger_mismatches(&pool).await.is_empty());
}

#[sqlx::test]
async fn a_count_waits_for_a_first_receipt_with_no_stock_row(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.store).await;

    // The linen's first receipt at the store, not yet committed: there is no
    // stock row there for the count to lock.
    let mut receipt = pool.begin().await.unwrap();
    sqlx::query("INSERT INTO material_stock (material_id, branch_id, quantity) VALUES ($1, $2, 5)")
        .bind(f.linen)
        .bind(f.store)
        .execute(&mut *receipt)
        .await
        .unwrap();

    let state = f.state.clone();
    let linen = f.linen;
    let counting = tokio::spawn(async move {
        service::save_count(
            &state,
            id,
            serde_json::from_value(json!({
                "itemKind": "material", "itemId": linen, "countedQuantity": 5,
            }))
            .unwrap(),
            &huda(),
        )
        .await
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(
        !counting.is_finished(),
        "the count must wait for the receipt"
    );
    receipt.commit().await.unwrap();
    let row = counting.await.unwrap().unwrap();
    assert_eq!(row.system_at_count, Some(5.0));

    // Applying the count keeps the received stock.
    confirm(&f, id).await.unwrap();
    assert_eq!(
        quantity(&pool, ItemKind::Material, f.linen, f.store).await,
        Some(5.0)
    );
    assert!(ledger_mismatches(&pool).await.is_empty());
}

#[sqlx::test]
async fn closed_stocktakes_keep_their_progress_and_clearing_never_fails(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;

    // A retired product with no stock is on the sheet only while counted;
    // clearing its count takes it off without an error.
    let retired: Uuid = sqlx::query_scalar(
        "INSERT INTO products (name, unit_price, is_active) VALUES ('Old tie', 3, false) RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    count(&f, id, ItemKind::Product, retired, 0.0, &huda())
        .await
        .unwrap();
    assert_eq!(
        service::get_stocktake(&f.state, id)
            .await
            .unwrap()
            .sheet_items,
        4
    );
    service::clear_count(&f.state, id, ItemKind::Product, retired)
        .await
        .unwrap();
    assert_eq!(
        service::get_stocktake(&f.state, id)
            .await
            .unwrap()
            .sheet_items,
        3
    );

    count(&f, id, ItemKind::Material, f.linen, 20.0, &huda())
        .await
        .unwrap();
    let abandoned = service::abandon_stocktake(&f.state, id, Default::default(), &huda())
        .await
        .unwrap();
    assert_eq!((abandoned.counted_items, abandoned.sheet_items), (1, 3));
    // A new product doesn't change a closed stocktake's progress.
    sqlx::query("INSERT INTO products (name, unit_price) VALUES ('Scarf', 4)")
        .execute(&pool)
        .await
        .unwrap();
    let after = service::get_stocktake(&f.state, id).await.unwrap();
    assert_eq!(after.sheet_items, 3);
    assert!(after.closed_at.unwrap() >= after.started_at);
}

#[sqlx::test]
async fn the_sheet_and_preview_show_stock_that_moved_since_counting(pool: PgPool) {
    let f = fixture(&pool).await;
    let id = start(&f, f.shop).await;
    count(&f, id, ItemKind::Material, f.linen, 16.0, &huda())
        .await
        .unwrap();
    count(&f, id, ItemKind::Material, f.cotton, 8.0, &huda())
        .await
        .unwrap();
    count(&f, id, ItemKind::Product, f.cufflinks, 1.0, &huda())
        .await
        .unwrap();
    // After the counts: linen sells 3 and receives 5; three cufflinks sell,
    // more than the one counted.
    sell(&f, 3.0, 3.0).await;
    materials::add_stock(
        &f.state,
        f.linen,
        serde_json::from_value(json!({ "entries": [{ "locationId": f.shop, "quantity": 5 }] }))
            .unwrap(),
        &huda(),
    )
    .await
    .unwrap();

    let moved = service::list_sheet(
        &f.state,
        id,
        filter("movedSinceCount", json!("true"), "boolean", "eq"),
    )
    .await
    .unwrap();
    assert_eq!(moved.total, 2);
    let linen = moved.data.iter().find(|r| r.item_id == f.linen).unwrap();
    assert_eq!(linen.movements_after, Some(2.0));
    assert_eq!(linen.expected_quantity, Some(18.0));
    assert!(linen.moved_since_count);
    let cotton = service::list_sheet(
        &f.state,
        id,
        filter("itemId", json!(f.cotton.to_string()), "select", "eq"),
    )
    .await
    .unwrap();
    assert_eq!(
        (
            cotton.data[0].movements_after,
            cotton.data[0].expected_quantity
        ),
        (Some(0.0), Some(8.0))
    );

    let preview = service::preview_stocktake(&f.state, id).await.unwrap();
    assert_eq!(
        (
            preview.counted_items,
            preview.changing_items,
            preview.moved_items,
            preview.below_zero_items,
        ),
        (3, 1, 2, 1)
    );
    // Linen: the system holds 20 - 3 + 5 = 22; confirm will set 18.
    assert_eq!(preview.material_change, -4.0);
    // All three items on the sheet are counted; a new one joins it uncounted.
    assert_eq!(preview.uncounted_items, 0);
    sqlx::query("INSERT INTO products (name, unit_price) VALUES ('Scarf', 4)")
        .execute(&pool)
        .await
        .unwrap();
    let preview = service::preview_stocktake(&f.state, id).await.unwrap();
    assert_eq!((preview.counted_items, preview.uncounted_items), (3, 1));
    // The preview writes nothing.
    assert!(stocktake_movements(&pool, id).await.is_empty());

    // Once the cufflinks are recounted and the stocktake confirmed, the sheet
    // reports what was applied.
    count(&f, id, ItemKind::Product, f.cufflinks, 7.0, &huda())
        .await
        .unwrap();
    confirm(&f, id).await.unwrap();
    let linen = service::list_sheet(
        &f.state,
        id,
        filter("itemId", json!(f.linen.to_string()), "select", "eq"),
    )
    .await
    .unwrap();
    assert_eq!(
        (
            linen.data[0].movements_after,
            linen.data[0].expected_quantity,
            linen.data[0].adjustment,
        ),
        (Some(2.0), Some(18.0), Some(-4.0))
    );
    assert!(matches!(
        service::preview_stocktake(&f.state, id).await,
        Err(AppError::Conflict(_))
    ));
}
