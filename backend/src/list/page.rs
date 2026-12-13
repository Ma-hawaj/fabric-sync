use serde::Serialize;
use sqlx::{postgres::PgRow, FromRow, PgPool, Postgres, Row};
use uuid::Uuid;

use crate::error::AppError;

use super::{
    columns::ListSpec,
    params::ListParams,
    sql::{self, BindValue, BuiltQuery},
};

/// The envelope every list endpoint returns. `total` is the number of rows
/// matching the filters, not the number returned, so the client can size its
/// pager without a second request.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub data: Vec<T>,
    pub page: i64,
    pub per_page: i64,
    pub total: i64,
    pub page_count: i64,
}

type PgQuery<'q> = sqlx::query::Query<'q, Postgres, sqlx::postgres::PgArguments>;

/// Prints a built statement and its binds before it is submitted to Postgres,
/// so the exact SQL a request produced is visible even if it later errors or
/// comes back with a surprising row set. `RUST_LOG=...list=debug` selects this
/// target; sqlx's own statement logging only fires after execution.
fn log_query(kind: &str, built: &BuiltQuery) {
    tracing::debug!(
        kind,
        binds = %format!("{:?}", built.binds),
        sql = %built.sql,
        "executing"
    );
}

fn bind_all<'q>(mut query: PgQuery<'q>, binds: &'q [BindValue]) -> PgQuery<'q> {
    for bind in binds {
        query = match bind {
            BindValue::Text(value) => query.bind(value),
            BindValue::TextList(values) => query.bind(values),
            BindValue::Number(value) => query.bind(value),
            BindValue::Bool(value) => query.bind(value),
            BindValue::Date(value) => query.bind(value),
            BindValue::Timestamp(value) => query.bind(value),
            BindValue::Uuid(value) => query.bind(value),
            BindValue::UuidList(values) => query.bind(values),
            BindValue::Int(value) => query.bind(value),
        };
    }

    query
}

/// Runs a feature's list query with the shared filtering, sorting and paging
/// applied. `T` is decoded straight off the row, so a feature contributes a
/// `ListSpec` and nothing else.
pub async fn fetch_page<T>(
    pool: &PgPool,
    spec: &ListSpec,
    params: &ListParams,
) -> Result<Page<T>, AppError>
where
    T: for<'r> FromRow<'r, PgRow> + Send + Unpin,
{
    let mut conn = pool.acquire().await?;
    fetch_page_on(&mut conn, spec, params).await
}

/// `fetch_page` on a connection the caller holds, such as a transaction's,
/// so a write can read its result back before it commits.
pub async fn fetch_page_on<T>(
    conn: &mut sqlx::PgConnection,
    spec: &ListSpec,
    params: &ListParams,
) -> Result<Page<T>, AppError>
where
    T: for<'r> FromRow<'r, PgRow> + Send + Unpin,
{
    let built = sql::build(spec, params)?;
    let count = sql::build_count(spec, params)?;
    log_query("list count", &count);
    let total = bind_all(sqlx::query(&count.sql), &count.binds)
        .fetch_one(&mut *conn)
        .await?
        .try_get::<i64, _>("list_total")?;

    log_query("list page", &built);
    let rows = bind_all(sqlx::query(&built.sql), &built.binds)
        .fetch_all(&mut *conn)
        .await?;

    let data = rows
        .iter()
        .map(T::from_row)
        .collect::<Result<Vec<_>, _>>()?;

    Ok(Page {
        data,
        page: params.page,
        per_page: params.effective_per_page(total),
        total,
        page_count: params.page_count(total),
    })
}

/// Single-entity lookup over the same base query, so a feature's `SELECT` is
/// written once and serves both its list and its by-id reads.
///
/// Takes any executor, so a caller can read inside its own transaction.
pub async fn fetch_by_id<'e, T>(
    db: impl sqlx::PgExecutor<'e>,
    spec: &ListSpec,
    id: Uuid,
) -> Result<Option<T>, AppError>
where
    T: for<'r> FromRow<'r, PgRow> + Send + Unpin,
{
    let built = sql::build_by_id(spec, id)?;
    log_query("list by id", &built);
    let row = bind_all(sqlx::query(&built.sql), &built.binds)
        .fetch_optional(db)
        .await?;

    Ok(row.as_ref().map(T::from_row).transpose()?)
}
