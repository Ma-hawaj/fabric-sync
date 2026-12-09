//! Date filters read a calendar day in the business time zone, not in the
//! database session's UTC. Driven through the real `ListParams` extractor, so
//! the zone comes from `TIMEZONE` the way it does for a request.

use axum::{extract::FromRequestParts, http::Request};
use serde_json::{json, Value};
use sqlx::PgPool;

use super::service;
use crate::{features::orders, list::ListParams, state::AppState, test_support};

/// 00:30 on 10 December in Bahrain (UTC+3) — still 9 December in UTC.
const JUST_AFTER_LOCAL_MIDNIGHT: &str = "2026-12-09T21:30:00Z";

async fn params(state: &AppState, filters: Value) -> ListParams {
    let query = serde_urlencoded::to_string([("filters", filters.to_string())]).unwrap();
    let (mut parts, ()) = Request::builder()
        .uri(format!("/invoices?{query}"))
        .body(())
        .unwrap()
        .into_parts();
    ListParams::from_request_parts(&mut parts, state)
        .await
        .unwrap()
}

fn filter(id: &str, variant: &str, operator: &str, value: Value) -> Value {
    json!([{ "id": id, "variant": variant, "operator": operator, "value": value }])
}

#[sqlx::test]
async fn date_filters_put_a_row_on_its_local_day(pool: PgPool) {
    let state = test_support::state_with(pool.clone(), None, None, |config| {
        config.timezone = "Asia/Bahrain".into();
    })
    .await;
    let (invoice, _, _, _) = test_support::invoice(&pool, 1, false).await;
    sqlx::query("UPDATE invoices SET invoice_date = $1::timestamptz WHERE id = $2")
        .bind(JUST_AFTER_LOCAL_MIDNIGHT)
        .bind(invoice)
        .execute(&pool)
        .await
        .unwrap();

    // (filter, whether the invoice should match)
    let cases = [
        (filter("date", "date", "eq", json!("2026-12-10")), true),
        (filter("date", "date", "eq", json!("2026-12-09")), false),
        (filter("date", "date", "ne", json!("2026-12-10")), false),
        (filter("date", "date", "lt", json!("2026-12-10")), false),
        (filter("date", "date", "lte", json!("2026-12-09")), false),
        (filter("date", "date", "gte", json!("2026-12-10")), true),
        (filter("date", "date", "gt", json!("2026-12-09")), true),
        (
            filter(
                "date",
                "dateRange",
                "isBetween",
                json!(["2026-12-10", "2026-12-10"]),
            ),
            true,
        ),
        (
            filter(
                "date",
                "dateRange",
                "isBetween",
                json!(["2026-12-01", "2026-12-09"]),
            ),
            false,
        ),
        (
            filter("date", "dateRange", "isBetween", json!(["2026-12-10", ""])),
            true,
        ),
        // An old URL's epoch value: Bahrain midnight on 10 December.
        (filter("date", "date", "eq", json!("1796850000000")), true),
    ];

    for (filters, expected) in cases {
        let page = service::list_invoices(&state, &params(&state, filters.clone()).await)
            .await
            .unwrap();
        assert_eq!(page.total, i64::from(expected), "invoices with {filters}");
    }

    // The orders list's invoice date reads the same column the same way.
    for (day, expected) in [("2026-12-10", 1), ("2026-12-09", 0)] {
        let filters = filter("invoiceDate", "date", "eq", json!(day));
        let page = orders::repository::list_orders(&state, &params(&state, filters).await)
            .await
            .unwrap();
        assert_eq!(page.total, expected, "orders on {day}");
    }
}
