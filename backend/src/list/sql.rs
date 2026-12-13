use chrono::{DateTime, Duration, LocalResult, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use uuid::Uuid;

use crate::error::AppError;

use super::{
    columns::{ColumnDef, ColumnKind, ListSpec},
    params::{FilterItem, FilterOperator, FilterValue, ListParams},
};

/// A value destined for a bind parameter. Filter text is parsed into one of
/// these up front so a malformed number or date is a 400 rather than a database
/// error, and so nothing a client sent is ever spliced into the statement.
#[derive(Clone, Debug, PartialEq)]
pub enum BindValue {
    Text(String),
    TextList(Vec<String>),
    Number(f64),
    Bool(bool),
    Date(NaiveDate),
    Timestamp(DateTime<Utc>),
    Uuid(Uuid),
    UuidList(Vec<Uuid>),
    Int(i64),
}

/// The statement and its bind values, in placeholder order.
#[derive(Clone, Debug, PartialEq)]
pub struct BuiltQuery {
    pub sql: String,
    pub binds: Vec<BindValue>,
}

/// Wraps a feature's query as a CTE and applies filtering, ordering and paging
/// to its output columns.
///
/// Working on the output rather than pushing predicates into the original query
/// is what lets one builder serve every endpoint: the `GROUP BY` + `json_agg`
/// shapes and the `LEFT JOIN LATERAL` shape all present as a flat row here. Each
/// base query already produces exactly one row per entity, so `LIMIT` over the
/// wrapper is a limit on entities.
pub fn build(spec: &ListSpec, params: &ListParams) -> Result<BuiltQuery, AppError> {
    let BuiltQuery { mut sql, mut binds } = build_filtered(spec, params, "base.*")?;

    sql.push_str("\nORDER BY ");
    for item in &params.sort {
        let column = spec.column(&item.id)?;
        sql.push_str(&format!(
            "{} {}, ",
            quote(column.sql),
            if item.desc { "DESC" } else { "ASC" }
        ));
    }
    sql.push_str(spec.default_order);

    if let Some(per_page) = params.per_page {
        binds.push(BindValue::Int(per_page));
        let limit = binds.len();
        binds.push(BindValue::Int(params.offset()));
        let offset = binds.len();
        sql.push_str(&format!("\nLIMIT ${limit} OFFSET ${offset}"));
    }

    Ok(BuiltQuery { sql, binds })
}

pub fn build_count(spec: &ListSpec, params: &ListParams) -> Result<BuiltQuery, AppError> {
    build_filtered(spec, params, "count(*) AS list_total")
}

fn build_filtered(
    spec: &ListSpec,
    params: &ListParams,
    selection: &str,
) -> Result<BuiltQuery, AppError> {
    let mut binds = Vec::new();
    let mut sql = format!(
        "WITH base AS (\n{}\n)\nSELECT {selection}\nFROM base",
        spec.base_sql.trim()
    );

    // Scope first, so its binds are numbered before the client's filters.
    let scope = params
        .scope
        .iter()
        .map(|filter| predicate(spec, filter, params.timezone, &mut binds))
        .collect::<Result<Vec<_>, _>>()?;
    let predicates = params
        .filters
        .iter()
        .map(|filter| predicate(spec, filter, params.timezone, &mut binds))
        .collect::<Result<Vec<_>, _>>()?;

    // The client's filters are joined by its own operator and grouped, so an
    // "any rule" request can never widen the feature's scope.
    let mut clauses = scope;
    if !predicates.is_empty() {
        clauses.push(if clauses.is_empty() {
            predicates.join(params.join.sql())
        } else {
            format!("({})", predicates.join(params.join.sql()))
        });
    }
    if !clauses.is_empty() {
        sql.push_str("\nWHERE ");
        sql.push_str(&clauses.join(" AND "));
    }

    Ok(BuiltQuery { sql, binds })
}

/// The single-row lookup that replaces each feature's hand-written
/// `WHERE id = $1` variant, so a base query is written once and serves both.
pub fn build_by_id(spec: &ListSpec, id: Uuid) -> Result<BuiltQuery, AppError> {
    let column = spec.column("id")?;

    Ok(BuiltQuery {
        sql: format!(
            "WITH base AS (\n{}\n)\nSELECT base.* FROM base WHERE {} = $1 LIMIT 1",
            spec.base_sql.trim(),
            quote(column.sql),
        ),
        binds: vec![BindValue::Uuid(id)],
    })
}

/// Identifiers come from the registry, never from a request, but they are still
/// quoted so a column named after a keyword can't change the parse.
fn quote(identifier: &str) -> String {
    format!("base.\"{identifier}\"")
}

fn predicate(
    spec: &ListSpec,
    filter: &FilterItem,
    zone: Tz,
    binds: &mut Vec<BindValue>,
) -> Result<String, AppError> {
    let column = spec.column(&filter.id)?;
    // A column's `filter_sql` widens what a "contains" search can hit (the
    // inventory's name also searches its colours' SKUs). Every other
    // comparison — exact, emptiness, and "does not contain", which would
    // otherwise hide a row for text it never shows — means the column as
    // displayed.
    let searched = match (filter.operator, column.filter_sql) {
        (FilterOperator::ILike, Some(filter_sql)) => filter_sql,
        _ => column.sql,
    };
    let name = quote(searched);

    // Emptiness is the one comparison that never binds a value, and what counts
    // as empty depends on the column's shape.
    match filter.operator {
        FilterOperator::IsEmpty => return Ok(empty_predicate(&name, column.kind, true)),
        FilterOperator::IsNotEmpty => return Ok(empty_predicate(&name, column.kind, false)),
        FilterOperator::IsRelativeToToday => {
            return Err(AppError::BadRequest(
                "the `isRelativeToToday` operator is not supported".to_string(),
            ))
        }
        _ => {}
    }

    match column.kind {
        ColumnKind::TextArray => array_predicate(&name, filter, binds),
        ColumnKind::Bool => bool_predicate(&name, filter, binds),
        ColumnKind::Text | ColumnKind::Uuid => text_predicate(&name, column, filter, binds),
        ColumnKind::Number
            if matches!(
                filter.operator,
                FilterOperator::ILike | FilterOperator::NotILike
            ) =>
        {
            text_predicate(&name, column, filter, binds)
        }
        ColumnKind::Number | ColumnKind::Date => {
            scalar_predicate(&name, column, filter, zone, binds)
        }
        ColumnKind::Timestamp => day_predicate(&name, filter, zone, binds),
    }
}

fn empty_predicate(name: &str, kind: ColumnKind, empty: bool) -> String {
    let test = match kind {
        ColumnKind::Text => format!("({name} IS NULL OR {name} = '')"),
        ColumnKind::TextArray => {
            format!("({name} IS NULL OR cardinality({name}) = 0)")
        }
        _ => format!("{name} IS NULL"),
    };

    if empty {
        test
    } else {
        format!("NOT {test}")
    }
}

fn array_predicate(
    name: &str,
    filter: &FilterItem,
    binds: &mut Vec<BindValue>,
) -> Result<String, AppError> {
    match filter.operator {
        // `&&` is array overlap: true when the row shares any element with the
        // selection, which is what "Has any of" means in the toolbar.
        FilterOperator::InArray | FilterOperator::Eq => {
            binds.push(BindValue::TextList(filter.value.as_many()));
            Ok(format!("{name} && ${}::text[]", binds.len()))
        }
        FilterOperator::NotInArray | FilterOperator::Ne => {
            binds.push(BindValue::TextList(filter.value.as_many()));
            Ok(format!("NOT ({name} && ${}::text[])", binds.len()))
        }
        FilterOperator::ILike => {
            binds.push(BindValue::Text(filter.value.as_one()?.to_string()));
            Ok(format!(
                "EXISTS (SELECT 1 FROM unnest({name}) AS element WHERE element ILIKE '%' || ${} || '%')",
                binds.len()
            ))
        }
        FilterOperator::NotILike => {
            binds.push(BindValue::Text(filter.value.as_one()?.to_string()));
            Ok(format!(
                "NOT EXISTS (SELECT 1 FROM unnest({name}) AS element WHERE element ILIKE '%' || ${} || '%')",
                binds.len()
            ))
        }
        other => Err(unsupported(other, ColumnKind::TextArray)),
    }
}

fn bool_predicate(
    name: &str,
    filter: &FilterItem,
    binds: &mut Vec<BindValue>,
) -> Result<String, AppError> {
    let operator = match filter.operator {
        FilterOperator::Eq => "=",
        FilterOperator::Ne => "IS DISTINCT FROM",
        other => return Err(unsupported(other, ColumnKind::Bool)),
    };

    let raw = filter.value.as_one()?;
    let value = match raw {
        "true" | "True" | "1" => true,
        "false" | "False" | "0" => false,
        other => {
            return Err(AppError::BadRequest(format!(
                "`{other}` is not a boolean value"
            )))
        }
    };

    binds.push(BindValue::Bool(value));
    Ok(format!("{name} {operator} ${}", binds.len()))
}

fn text_predicate(
    name: &str,
    column: ColumnDef,
    filter: &FilterItem,
    binds: &mut Vec<BindValue>,
) -> Result<String, AppError> {
    // UUIDs and numbers can be searched by a few characters in a text box.
    // Cast only for substring operators; exact comparisons keep their types.
    let as_text = if matches!(column.kind, ColumnKind::Uuid | ColumnKind::Number) {
        format!("{name}::text")
    } else {
        name.to_string()
    };

    match filter.operator {
        FilterOperator::ILike => {
            binds.push(BindValue::Text(filter.value.as_one()?.to_string()));
            Ok(format!("{as_text} ILIKE '%' || ${} || '%'", binds.len()))
        }
        FilterOperator::NotILike => {
            binds.push(BindValue::Text(filter.value.as_one()?.to_string()));
            Ok(format!(
                "({as_text} IS NULL OR {as_text} NOT ILIKE '%' || ${} || '%')",
                binds.len()
            ))
        }
        FilterOperator::Eq => {
            binds.push(text_bind(column, filter.value.as_one()?)?);
            Ok(format!("{name} = ${}", binds.len()))
        }
        FilterOperator::Ne => {
            binds.push(text_bind(column, filter.value.as_one()?)?);
            Ok(format!("{name} IS DISTINCT FROM ${}", binds.len()))
        }
        FilterOperator::InArray => {
            binds.push(text_list_bind(column, &filter.value)?);
            Ok(format!("{name} = ANY(${})", binds.len()))
        }
        FilterOperator::NotInArray => {
            binds.push(text_list_bind(column, &filter.value)?);
            Ok(format!("NOT ({name} = ANY(${}))", binds.len()))
        }
        other => Err(unsupported(other, column.kind)),
    }
}

fn scalar_predicate(
    name: &str,
    column: ColumnDef,
    filter: &FilterItem,
    zone: Tz,
    binds: &mut Vec<BindValue>,
) -> Result<String, AppError> {
    let comparison = match filter.operator {
        FilterOperator::Eq => Some("="),
        FilterOperator::Lt => Some("<"),
        FilterOperator::Lte => Some("<="),
        FilterOperator::Gt => Some(">"),
        FilterOperator::Gte => Some(">="),
        FilterOperator::Ne | FilterOperator::IsBetween => None,
        other => return Err(unsupported(other, column.kind)),
    };

    if let Some(comparison) = comparison {
        binds.push(scalar_bind(column, filter.value.as_one()?, zone)?);
        return Ok(format!("{name} {comparison} ${}", binds.len()));
    }

    if filter.operator == FilterOperator::Ne {
        binds.push(scalar_bind(column, filter.value.as_one()?, zone)?);
        return Ok(format!("{name} IS DISTINCT FROM ${}", binds.len()));
    }

    // `isBetween` is the only two-value operator, and either bound may be blank
    // — the slider and date-range controls both emit half-open ranges.
    let (lower, upper) = filter.value.as_pair()?;
    let mut parts = Vec::new();

    if let Some(lower) = lower {
        binds.push(scalar_bind(column, lower, zone)?);
        parts.push(format!("{name} >= ${}", binds.len()));
    }
    if let Some(upper) = upper {
        binds.push(scalar_bind(column, upper, zone)?);
        parts.push(format!("{name} <= ${}", binds.len()));
    }

    if parts.is_empty() {
        // Both sides blank: the filter says nothing, so it must not remove rows.
        return Ok("TRUE".to_string());
    }

    Ok(format!("({})", parts.join(" AND ")))
}

fn text_bind(column: ColumnDef, raw: &str) -> Result<BindValue, AppError> {
    match column.kind {
        ColumnKind::Uuid => Ok(BindValue::Uuid(parse_uuid(raw)?)),
        _ => Ok(BindValue::Text(raw.to_string())),
    }
}

fn text_list_bind(column: ColumnDef, value: &FilterValue) -> Result<BindValue, AppError> {
    match column.kind {
        ColumnKind::Uuid => Ok(BindValue::UuidList(
            value
                .as_many()
                .iter()
                .map(|raw| parse_uuid(raw))
                .collect::<Result<Vec<_>, _>>()?,
        )),
        _ => Ok(BindValue::TextList(value.as_many())),
    }
}

fn scalar_bind(column: ColumnDef, raw: &str, zone: Tz) -> Result<BindValue, AppError> {
    match column.kind {
        ColumnKind::Number => raw
            .trim()
            .parse::<f64>()
            .map(BindValue::Number)
            .map_err(|_| AppError::BadRequest(format!("`{raw}` is not a number"))),
        ColumnKind::Date => parse_date(raw, zone).map(BindValue::Date),
        _ => Ok(BindValue::Text(raw.to_string())),
    }
}

/// A `timestamptz` column compared by calendar day in `zone`. Every day
/// becomes the half-open range `[start of day, start of next day)`, so each
/// comparison is a plain range on the stored instant — exact at local
/// midnight, and able to use the column's index, which a `::date` cast is not.
fn day_predicate(
    name: &str,
    filter: &FilterItem,
    zone: Tz,
    binds: &mut Vec<BindValue>,
) -> Result<String, AppError> {
    let mut bind = |instant: DateTime<Utc>| {
        binds.push(BindValue::Timestamp(instant));
        binds.len()
    };
    let day = |raw: &str| parse_date(raw, zone);

    let sql = match filter.operator {
        FilterOperator::Eq => {
            let date = day(filter.value.as_one()?)?;
            let start = bind(start_of_day(date, zone));
            let end = bind(start_of_day(next_day(date)?, zone));
            format!("({name} >= ${start} AND {name} < ${end})")
        }
        // Matches the other kinds' `IS DISTINCT FROM`: a row with no value is
        // not on the day, so it stays in.
        FilterOperator::Ne => {
            let date = day(filter.value.as_one()?)?;
            let start = bind(start_of_day(date, zone));
            let end = bind(start_of_day(next_day(date)?, zone));
            format!("({name} IS NULL OR {name} < ${start} OR {name} >= ${end})")
        }
        FilterOperator::Lt => {
            let date = day(filter.value.as_one()?)?;
            format!("{name} < ${}", bind(start_of_day(date, zone)))
        }
        FilterOperator::Lte => {
            let date = day(filter.value.as_one()?)?;
            format!("{name} < ${}", bind(start_of_day(next_day(date)?, zone)))
        }
        FilterOperator::Gt => {
            let date = day(filter.value.as_one()?)?;
            format!("{name} >= ${}", bind(start_of_day(next_day(date)?, zone)))
        }
        FilterOperator::Gte => {
            let date = day(filter.value.as_one()?)?;
            format!("{name} >= ${}", bind(start_of_day(date, zone)))
        }
        // Both ends are whole days: from the start of the first to the end of
        // the last. Either side may be blank, as for the other range filters.
        FilterOperator::IsBetween => {
            let (lower, upper) = filter.value.as_pair()?;
            let mut parts = Vec::new();
            if let Some(lower) = lower {
                let date = day(lower)?;
                parts.push(format!("{name} >= ${}", bind(start_of_day(date, zone))));
            }
            if let Some(upper) = upper {
                let date = day(upper)?;
                parts.push(format!(
                    "{name} < ${}",
                    bind(start_of_day(next_day(date)?, zone))
                ));
            }
            if parts.is_empty() {
                return Ok("TRUE".to_string());
            }
            format!("({})", parts.join(" AND "))
        }
        other => return Err(unsupported(other, ColumnKind::Timestamp)),
    };

    Ok(sql)
}

fn next_day(date: NaiveDate) -> Result<NaiveDate, AppError> {
    date.succ_opt()
        .ok_or_else(|| AppError::BadRequest(format!("`{date}` is out of range")))
}

/// The first instant of `date` in `zone`. Midnight is normally that instant;
/// where a daylight-saving change skips midnight, the day starts at the first
/// local time that exists, and where midnight happens twice, at the earlier.
fn start_of_day(date: NaiveDate, zone: Tz) -> DateTime<Utc> {
    let midnight = date.and_time(NaiveTime::MIN);
    let mut local = midnight;
    // DST gaps are at most a few hours; stepping by minutes finds the end of
    // one without assuming its length.
    while local < midnight + Duration::days(1) {
        match zone.from_local_datetime(&local) {
            LocalResult::Single(instant) | LocalResult::Ambiguous(instant, _) => {
                return instant.with_timezone(&Utc);
            }
            LocalResult::None => local += Duration::minutes(1),
        }
    }
    // Unreachable for any real zone; fall back to reading midnight as UTC.
    Utc.from_utc_datetime(&midnight)
}

fn parse_uuid(raw: &str) -> Result<Uuid, AppError> {
    Uuid::parse_str(raw.trim()).map_err(|_| AppError::BadRequest(format!("`{raw}` is not an id")))
}

/// Dates arrive as `YYYY-MM-DD`, the calendar day the user picked — what the
/// frontend's date controls send. Epoch milliseconds, which older shared URLs
/// still carry, are accepted too and read as a day in the business `zone`:
/// they were the browser's local midnight, and reading them in UTC would move
/// a Bahrain midnight (21:00 UTC) to the previous day.
fn parse_date(raw: &str, zone: Tz) -> Result<NaiveDate, AppError> {
    let raw = raw.trim();

    if !raw.is_empty() && raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return raw
            .parse::<i64>()
            .ok()
            .and_then(DateTime::from_timestamp_millis)
            .map(|timestamp| timestamp.with_timezone(&zone).date_naive())
            .ok_or_else(|| AppError::BadRequest(format!("`{raw}` is not a date")));
    }

    NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .map_err(|_| AppError::BadRequest(format!("`{raw}` is not a date")))
}

fn unsupported(operator: FilterOperator, kind: ColumnKind) -> AppError {
    AppError::BadRequest(format!(
        "operator {operator:?} cannot be used on a {kind:?} column"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::list::params::{parse, RawListParams};
    use serde_json::json;

    const SPEC: ListSpec = ListSpec {
        base_sql: "SELECT id, name, total, due_on, active, tags FROM widgets",
        columns: &[
            ("id", ColumnDef::new("id", ColumnKind::Uuid)),
            ("name", ColumnDef::new("name", ColumnKind::Text)),
            ("total", ColumnDef::new("total", ColumnKind::Number)),
            ("dueOn", ColumnDef::new("due_on", ColumnKind::Date)),
            ("active", ColumnDef::new("active", ColumnKind::Bool)),
            ("tags", ColumnDef::new("tags", ColumnKind::TextArray)),
        ],
        default_order: "id DESC",
    };

    fn params(value: serde_json::Value) -> ListParams {
        let raw: RawListParams = serde_json::from_value(value).unwrap();
        parse(raw).unwrap()
    }

    fn filtered(filters: serde_json::Value) -> Result<BuiltQuery, AppError> {
        build(&SPEC, &params(json!({ "filters": filters.to_string() })))
    }

    #[test]
    fn an_empty_request_wraps_the_base_query_and_orders_by_the_tie_breaker() {
        let built = build(&SPEC, &params(json!({}))).unwrap();

        assert!(built.sql.starts_with("WITH base AS ("), "{}", built.sql);
        assert!(built.sql.contains("SELECT base.*\nFROM base"));
        assert!(!built.sql.contains("WHERE"));
        assert!(built.sql.trim_end().ends_with("ORDER BY id DESC"));
        assert!(built.binds.is_empty());
    }

    #[test]
    fn a_scope_is_anded_in_front_of_an_or_group_of_client_filters() {
        let id = Uuid::nil();
        let request = params(json!({
            "joinOperator": "or",
            "filters": json!([
                { "id": "name", "value": "zab", "variant": "text", "operator": "iLike" },
                { "id": "active", "value": true, "variant": "boolean", "operator": "eq" },
            ])
            .to_string(),
        }))
        .scoped_eq("id", id.to_string());
        let built = build(&SPEC, &request).unwrap();
        assert!(
            built.sql.contains(
                "WHERE base.\"id\" = $1 AND (base.\"name\" ILIKE '%' || $2 || '%' OR base.\"active\" = $3)"
            ),
            "{}",
            built.sql
        );
        assert_eq!(built.binds[0], BindValue::Uuid(id));
        let count = build_count(&SPEC, &request).unwrap();
        assert!(
            count.sql.contains("WHERE base.\"id\" = $1 AND ("),
            "{}",
            count.sql
        );

        // A scope on its own needs no group.
        let only = build(&SPEC, &params(json!({})).scoped_eq("id", id.to_string())).unwrap();
        assert!(
            only.sql.contains("WHERE base.\"id\" = $1\n"),
            "{}",
            only.sql
        );
    }

    #[test]
    fn a_column_can_filter_on_one_output_and_sort_on_another() {
        const SPLIT: ListSpec = ListSpec {
            base_sql: "SELECT id, name, search_text FROM widgets",
            columns: &[(
                "name",
                ColumnDef::new("name", ColumnKind::Text).filtered_on("search_text"),
            )],
            default_order: "id DESC",
        };
        let built = build(
            &SPLIT,
            &params(json!({
                "sort": json!([{ "id": "name", "desc": false }]).to_string(),
                "filters": json!([
                    { "id": "name", "value": "zab", "variant": "text", "operator": "iLike" }
                ])
                .to_string(),
            })),
        )
        .unwrap();
        assert!(
            built.sql.contains("WHERE base.\"search_text\" ILIKE"),
            "{}",
            built.sql
        );
        assert!(
            built.sql.contains("ORDER BY base.\"name\" ASC"),
            "{}",
            built.sql
        );
    }

    #[test]
    fn only_contains_searches_the_wider_column() {
        const SPLIT: ListSpec = ListSpec {
            base_sql: "SELECT id, name, search_text FROM widgets",
            columns: &[(
                "name",
                ColumnDef::new("name", ColumnKind::Text).filtered_on("search_text"),
            )],
            default_order: "id DESC",
        };
        for operator in ["eq", "ne", "notILike"] {
            let built = build(
                &SPLIT,
                &params(json!({
                    "filters": json!([
                        { "id": "name", "value": "Wool Blend", "variant": "text", "operator": operator }
                    ])
                    .to_string(),
                })),
            )
            .unwrap();
            let filter = &built.sql[built.sql.find("WHERE").unwrap()..];
            assert!(filter.contains("base.\"name\""), "{}", built.sql);
            assert!(!filter.contains("search_text"), "{}", built.sql);
        }
    }

    #[test]
    fn paging_binds_limit_and_offset_last() {
        let built = build(&SPEC, &params(json!({ "page": 3, "perPage": 10 }))).unwrap();

        assert!(built.sql.trim_end().ends_with("LIMIT $1 OFFSET $2"));
        assert_eq!(built.binds, vec![BindValue::Int(10), BindValue::Int(20)]);
    }

    #[test]
    fn filter_binds_are_numbered_before_the_paging_binds() {
        let built = build(
            &SPEC,
            &params(json!({
                "page": 2,
                "perPage": 5,
                "filters": json!([
                    { "id": "name", "value": "ali", "variant": "text", "operator": "iLike" }
                ])
                .to_string(),
            })),
        )
        .unwrap();

        assert!(
            built.sql.contains("ILIKE '%' || $1 || '%'"),
            "{}",
            built.sql
        );
        assert!(built.sql.trim_end().ends_with("LIMIT $2 OFFSET $3"));
        assert_eq!(
            built.binds,
            vec![
                BindValue::Text("ali".to_string()),
                BindValue::Int(5),
                BindValue::Int(5),
            ]
        );
    }

    #[test]
    fn count_reuses_filters_without_sorting_or_paging() {
        let params = params(json!({
            "page": 3,
            "perPage": 10,
            "sort": json!([{ "id": "name", "desc": true }]).to_string(),
            "filters": json!([
                { "id": "name", "value": "ali", "variant": "text", "operator": "iLike" },
                { "id": "total", "value": "10", "variant": "number", "operator": "gt" }
            ]).to_string(),
            "joinOperator": "or",
        }));

        let page = build(&SPEC, &params).unwrap();
        let count = build_count(&SPEC, &params).unwrap();

        assert!(count
            .sql
            .contains("SELECT count(*) AS list_total\nFROM base"));
        assert!(count.sql.contains("$1 || '%' OR base.\"total\" > $2"));
        assert!(!count.sql.contains("ORDER BY"));
        assert!(!count.sql.contains("LIMIT"));
        assert!(!count.sql.contains("OFFSET"));
        assert_eq!(count.binds, page.binds[..2]);
    }

    #[test]
    fn a_sort_precedes_the_default_order() {
        let built = build(
            &SPEC,
            &params(json!({
                "sort": json!([{ "id": "name", "desc": true }]).to_string(),
            })),
        )
        .unwrap();

        assert!(
            built.sql.contains("ORDER BY base.\"name\" DESC, id DESC"),
            "{}",
            built.sql
        );
    }

    #[test]
    fn several_sorts_are_applied_in_order() {
        let built = build(
            &SPEC,
            &params(json!({
                "sort": json!([
                    { "id": "total", "desc": false },
                    { "id": "name", "desc": true },
                ])
                .to_string(),
            })),
        )
        .unwrap();

        assert!(
            built
                .sql
                .contains("ORDER BY base.\"total\" ASC, base.\"name\" DESC, id DESC"),
            "{}",
            built.sql
        );
    }

    #[test]
    fn several_filters_join_with_and_by_default_and_or_on_request() {
        let two = json!([
            { "id": "name", "value": "ali", "variant": "text", "operator": "iLike" },
            { "id": "total", "value": "10", "variant": "number", "operator": "gt" },
        ]);

        let and = filtered(two.clone()).unwrap();
        assert!(
            and.sql.contains("$1 || '%' AND base.\"total\" > $2"),
            "{}",
            and.sql
        );

        let or = build(
            &SPEC,
            &params(json!({ "filters": two.to_string(), "joinOperator": "or" })),
        )
        .unwrap();
        assert!(
            or.sql.contains("$1 || '%' OR base.\"total\" > $2"),
            "{}",
            or.sql
        );
    }

    #[test]
    fn text_operators_render_the_expected_sql() {
        let cases = [
            ("iLike", "base.\"name\" ILIKE '%' || $1 || '%'"),
            (
                "notILike",
                "(base.\"name\" IS NULL OR base.\"name\" NOT ILIKE '%' || $1 || '%')",
            ),
            ("eq", "base.\"name\" = $1"),
            ("ne", "base.\"name\" IS DISTINCT FROM $1"),
        ];

        for (operator, expected) in cases {
            let built = filtered(json!([
                { "id": "name", "value": "ali", "variant": "text", "operator": operator }
            ]))
            .unwrap();

            assert!(built.sql.contains(expected), "{operator}: {}", built.sql);
            assert_eq!(built.binds, vec![BindValue::Text("ali".to_string())]);
        }
    }

    #[test]
    fn a_multi_select_on_a_text_column_binds_a_list() {
        let built = filtered(json!([
            {
                "id": "name",
                "value": ["paid", "partial"],
                "variant": "multiSelect",
                "operator": "inArray",
            }
        ]))
        .unwrap();

        assert!(
            built.sql.contains("base.\"name\" = ANY($1)"),
            "{}",
            built.sql
        );
        assert_eq!(
            built.binds,
            vec![BindValue::TextList(vec![
                "paid".to_string(),
                "partial".to_string()
            ])]
        );
    }

    #[test]
    fn an_array_column_is_matched_by_overlap() {
        let built = filtered(json!([
            {
                "id": "tags",
                "value": ["cotton", "linen"],
                "variant": "multiSelect",
                "operator": "inArray",
            }
        ]))
        .unwrap();

        assert!(
            built.sql.contains("base.\"tags\" && $1::text[]"),
            "{}",
            built.sql
        );

        let excluded = filtered(json!([
            { "id": "tags", "value": ["cotton"], "variant": "multiSelect", "operator": "notInArray" }
        ]))
        .unwrap();

        assert!(
            excluded.sql.contains("NOT (base.\"tags\" && $1::text[])"),
            "{}",
            excluded.sql
        );
    }

    #[test]
    fn a_text_search_on_an_array_column_matches_any_element() {
        let built = filtered(json!([
            { "id": "tags", "value": "cot", "variant": "text", "operator": "iLike" }
        ]))
        .unwrap();

        assert!(
            built
                .sql
                .contains("EXISTS (SELECT 1 FROM unnest(base.\"tags\") AS element"),
            "{}",
            built.sql
        );
    }

    #[test]
    fn a_uuid_column_is_compared_as_text_for_substring_search() {
        let built = filtered(json!([
            { "id": "id", "value": "0193", "variant": "text", "operator": "iLike" }
        ]))
        .unwrap();

        assert!(
            built
                .sql
                .contains("base.\"id\"::text ILIKE '%' || $1 || '%'"),
            "{}",
            built.sql
        );
        assert_eq!(built.binds, vec![BindValue::Text("0193".to_string())]);
    }

    #[test]
    fn number_substring_searches_cast_to_text_and_bind_text() {
        let cases = [
            ("iLike", "base.\"total\"::text ILIKE '%' || $1 || '%'"),
            (
                "notILike",
                "(base.\"total\"::text IS NULL OR base.\"total\"::text NOT ILIKE '%' || $1 || '%')",
            ),
        ];

        for (operator, expected) in cases {
            let built = filtered(json!([
                { "id": "total", "value": "62", "variant": "text", "operator": operator }
            ]))
            .unwrap();

            assert!(built.sql.contains(expected), "{operator}: {}", built.sql);
            assert_eq!(built.binds, vec![BindValue::Text("62".to_string())]);
        }
    }

    #[test]
    fn a_uuid_column_binds_a_uuid_for_exact_comparison() {
        let id = "0192f7a0-0000-7000-8000-000000000000";
        let built = filtered(json!([
            { "id": "id", "value": id, "variant": "text", "operator": "eq" }
        ]))
        .unwrap();

        assert_eq!(
            built.binds,
            vec![BindValue::Uuid(Uuid::parse_str(id).unwrap())]
        );
    }

    #[test]
    fn a_range_filter_binds_both_bounds() {
        let built = filtered(json!([
            {
                "id": "total",
                "value": ["10", "500"],
                "variant": "range",
                "operator": "isBetween",
            }
        ]))
        .unwrap();

        assert!(
            built
                .sql
                .contains("(base.\"total\" >= $1 AND base.\"total\" <= $2)"),
            "{}",
            built.sql
        );
        assert_eq!(
            built.binds,
            vec![BindValue::Number(10.0), BindValue::Number(500.0)]
        );
    }

    #[test]
    fn a_half_open_range_binds_only_the_side_it_has() {
        let built = filtered(json!([
            { "id": "total", "value": ["10", ""], "variant": "range", "operator": "isBetween" }
        ]))
        .unwrap();

        assert!(
            built.sql.contains("(base.\"total\" >= $1)"),
            "{}",
            built.sql
        );
        assert_eq!(built.binds, vec![BindValue::Number(10.0)]);
    }

    #[test]
    fn a_range_with_no_bounds_at_all_removes_no_rows() {
        let built = filtered(json!([
            { "id": "total", "value": ["", ""], "variant": "range", "operator": "isBetween" }
        ]))
        .unwrap();

        assert!(built.sql.contains("WHERE TRUE"), "{}", built.sql);
        assert!(built.binds.is_empty());
    }

    const STAMPED: ListSpec = ListSpec {
        base_sql: "SELECT id, created_at FROM widgets",
        columns: &[(
            "createdAt",
            ColumnDef::new("created_at", ColumnKind::Timestamp),
        )],
        default_order: "id DESC",
    };

    fn in_bahrain(filters: serde_json::Value) -> Result<BuiltQuery, AppError> {
        let request =
            params(json!({ "filters": filters.to_string() })).in_timezone(chrono_tz::Asia::Bahrain);
        build(&STAMPED, &request)
    }

    /// An instant, from RFC 3339 text, as a bind.
    fn at(text: &str) -> BindValue {
        BindValue::Timestamp(DateTime::parse_from_rfc3339(text).unwrap().to_utc())
    }

    #[test]
    fn a_timestamp_day_is_the_range_of_instants_it_covers_in_the_business_zone() {
        // 10 December in Bahrain (UTC+3) runs from 21:00 UTC on the 9th.
        let built = in_bahrain(json!([
            { "id": "createdAt", "value": "2026-12-10", "variant": "date", "operator": "eq" }
        ]))
        .unwrap();
        assert!(
            built
                .sql
                .contains("WHERE (base.\"created_at\" >= $1 AND base.\"created_at\" < $2)"),
            "{}",
            built.sql
        );
        assert!(!built.sql.contains("::date"), "{}", built.sql);
        assert_eq!(
            built.binds,
            vec![at("2026-12-09T21:00:00Z"), at("2026-12-10T21:00:00Z")]
        );
    }

    #[test]
    fn timestamp_comparisons_round_to_whole_local_days() {
        let cases = [
            ("ne", "(base.\"created_at\" IS NULL OR base.\"created_at\" < $1 OR base.\"created_at\" >= $2)", vec![at("2026-12-09T21:00:00Z"), at("2026-12-10T21:00:00Z")]),
            ("lt", "base.\"created_at\" < $1", vec![at("2026-12-09T21:00:00Z")]),
            ("lte", "base.\"created_at\" < $1", vec![at("2026-12-10T21:00:00Z")]),
            ("gt", "base.\"created_at\" >= $1", vec![at("2026-12-10T21:00:00Z")]),
            ("gte", "base.\"created_at\" >= $1", vec![at("2026-12-09T21:00:00Z")]),
        ];

        for (operator, sql, binds) in cases {
            let built = in_bahrain(json!([
                { "id": "createdAt", "value": "2026-12-10", "variant": "date", "operator": operator }
            ]))
            .unwrap();
            assert!(built.sql.contains(sql), "{operator}: {}", built.sql);
            assert_eq!(built.binds, binds, "{operator}");
        }
    }

    #[test]
    fn a_timestamp_range_includes_the_whole_of_its_last_day() {
        let built = in_bahrain(json!([
            { "id": "createdAt", "value": ["2026-12-01", "2026-12-10"], "variant": "dateRange", "operator": "isBetween" }
        ]))
        .unwrap();
        assert!(
            built
                .sql
                .contains("(base.\"created_at\" >= $1 AND base.\"created_at\" < $2)"),
            "{}",
            built.sql
        );
        assert_eq!(
            built.binds,
            vec![at("2026-11-30T21:00:00Z"), at("2026-12-10T21:00:00Z")]
        );

        let open = in_bahrain(json!([
            { "id": "createdAt", "value": ["", "2026-12-10"], "variant": "dateRange", "operator": "isBetween" }
        ]))
        .unwrap();
        assert!(
            open.sql.contains("(base.\"created_at\" < $1)"),
            "{}",
            open.sql
        );
        assert_eq!(open.binds, vec![at("2026-12-10T21:00:00Z")]);

        let none = in_bahrain(json!([
            { "id": "createdAt", "value": ["", ""], "variant": "dateRange", "operator": "isBetween" }
        ]))
        .unwrap();
        assert!(none.sql.contains("WHERE TRUE"), "{}", none.sql);
        assert!(none.binds.is_empty());
    }

    #[test]
    fn epoch_milliseconds_are_read_as_a_day_in_the_business_zone() {
        // Midnight on 10 December in a Bahrain browser: 21:00 UTC on the 9th.
        // Read in UTC that would be the 9th.
        let built = in_bahrain(json!([
            { "id": "createdAt", "value": "1796850000000", "variant": "date", "operator": "eq" }
        ]))
        .unwrap();
        assert_eq!(
            built.binds,
            vec![at("2026-12-09T21:00:00Z"), at("2026-12-10T21:00:00Z")]
        );
    }

    #[test]
    fn a_timestamp_rejects_text_operators_and_bad_dates() {
        for (operator, value) in [("iLike", "2026"), ("eq", "10/12/2026")] {
            assert!(
                matches!(
                    in_bahrain(json!([
                        { "id": "createdAt", "value": value, "variant": "date", "operator": operator }
                    ])),
                    Err(AppError::BadRequest(_))
                ),
                "{operator} {value}"
            );
        }
    }

    #[test]
    fn a_day_whose_midnight_is_skipped_starts_at_its_first_real_instant() {
        // Clocks in Santiago jumped from 00:00 to 01:00 on 7 September 2025.
        let start = start_of_day(
            NaiveDate::from_ymd_opt(2025, 9, 7).unwrap(),
            chrono_tz::America::Santiago,
        );
        assert_eq!(BindValue::Timestamp(start), at("2025-09-07T04:00:00Z"));
    }

    #[test]
    fn dates_are_accepted_as_iso_text_or_epoch_milliseconds() {
        let iso = filtered(json!([
            { "id": "dueOn", "value": "2026-07-30", "variant": "date", "operator": "eq" }
        ]))
        .unwrap();

        let epoch = filtered(json!([
            { "id": "dueOn", "value": "1785369600000", "variant": "date", "operator": "eq" }
        ]))
        .unwrap();

        let expected = BindValue::Date(NaiveDate::from_ymd_opt(2026, 7, 30).unwrap());
        assert_eq!(iso.binds, vec![expected.clone()]);
        assert_eq!(epoch.binds, vec![expected]);
    }

    #[test]
    fn booleans_accept_the_spellings_a_url_can_carry() {
        for raw in ["true", "1"] {
            let built = filtered(json!([
                { "id": "active", "value": raw, "variant": "boolean", "operator": "eq" }
            ]))
            .unwrap();

            assert_eq!(built.binds, vec![BindValue::Bool(true)], "{raw}");
        }

        for raw in ["false", "0"] {
            let built = filtered(json!([
                { "id": "active", "value": raw, "variant": "boolean", "operator": "eq" }
            ]))
            .unwrap();

            assert_eq!(built.binds, vec![BindValue::Bool(false)], "{raw}");
        }
    }

    #[test]
    fn emptiness_checks_bind_nothing_and_know_the_column_shape() {
        let text = filtered(json!([
            { "id": "name", "value": "", "variant": "text", "operator": "isEmpty" }
        ]))
        .unwrap();
        assert!(
            text.sql
                .contains("(base.\"name\" IS NULL OR base.\"name\" = '')"),
            "{}",
            text.sql
        );
        assert!(text.binds.is_empty());

        let tags = filtered(json!([
            { "id": "tags", "value": "", "variant": "multiSelect", "operator": "isNotEmpty" }
        ]))
        .unwrap();
        assert!(
            tags.sql.contains("cardinality(base.\"tags\")"),
            "{}",
            tags.sql
        );
        assert!(tags.sql.contains("NOT ("), "{}", tags.sql);

        let total = filtered(json!([
            { "id": "total", "value": "", "variant": "number", "operator": "isEmpty" }
        ]))
        .unwrap();
        assert!(
            total.sql.contains("base.\"total\" IS NULL"),
            "{}",
            total.sql
        );
    }

    #[test]
    fn an_unknown_column_is_rejected_whether_sorted_or_filtered() {
        let sorted = build(
            &SPEC,
            &params(json!({ "sort": json!([{ "id": "nope", "desc": false }]).to_string() })),
        )
        .unwrap_err();
        assert!(matches!(sorted, AppError::BadRequest(_)));

        let filter = filtered(json!([
            { "id": "nope", "value": "x", "variant": "text", "operator": "eq" }
        ]))
        .unwrap_err();
        assert!(matches!(filter, AppError::BadRequest(_)));
    }

    #[test]
    fn an_operator_the_column_cannot_answer_is_rejected() {
        let cases = [
            ("active", "isBetween", "boolean"),
            ("tags", "gt", "multiSelect"),
            ("total", "inArray", "number"),
            ("name", "lt", "text"),
        ];

        for (id, operator, variant) in cases {
            let error = filtered(json!([
                { "id": id, "value": "1", "variant": variant, "operator": operator }
            ]))
            .unwrap_err();

            assert!(
                matches!(error, AppError::BadRequest(_)),
                "{id} {operator}: {error:?}"
            );
        }
    }

    #[test]
    fn is_relative_to_today_is_rejected_rather_than_silently_ignored() {
        let error = filtered(json!([
            { "id": "dueOn", "value": "today", "variant": "date", "operator": "isRelativeToToday" }
        ]))
        .unwrap_err();

        assert!(matches!(error, AppError::BadRequest(_)));
    }

    #[test]
    fn unparseable_values_are_rejected_before_reaching_the_database() {
        let cases = [
            ("total", "number", "eq", "not-a-number"),
            ("dueOn", "date", "eq", "not-a-date"),
            ("active", "boolean", "eq", "maybe"),
            ("id", "text", "eq", "not-an-id"),
        ];

        for (id, variant, operator, value) in cases {
            let error = filtered(json!([
                { "id": id, "value": value, "variant": variant, "operator": operator }
            ]))
            .unwrap_err();

            assert!(matches!(error, AppError::BadRequest(_)), "{id}={value:?}");
        }
    }

    #[test]
    fn a_lookup_by_id_binds_the_id_alone() {
        let id = Uuid::parse_str("0192f7a0-0000-7000-8000-000000000000").unwrap();
        let built = build_by_id(&SPEC, id).unwrap();

        assert!(
            built.sql.contains("WHERE base.\"id\" = $1 LIMIT 1"),
            "{}",
            built.sql
        );
        assert_eq!(built.binds, vec![BindValue::Uuid(id)]);
    }
}
