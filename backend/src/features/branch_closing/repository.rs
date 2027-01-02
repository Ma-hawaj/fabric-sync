use chrono::{DateTime, NaiveDate, Utc};
use sqlx::{types::Json, PgConnection};
use uuid::Uuid;

use super::types::*;

const LOCK_PREFIX: &str = "branch-day:";

pub async fn lock_shared(db: &mut PgConnection, branch_id: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))")
        .bind(format!("{LOCK_PREFIX}{branch_id}"))
        .execute(db)
        .await?;
    Ok(())
}

pub async fn lock_exclusive(db: &mut PgConnection, branch_id: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("{LOCK_PREFIX}{branch_id}"))
        .execute(db)
        .await?;
    Ok(())
}

pub async fn transaction_time(db: &mut PgConnection) -> Result<DateTime<Utc>, sqlx::Error> {
    sqlx::query_scalar!(r#"SELECT now() AS "now!""#)
        .fetch_one(db)
        .await
}

pub async fn invoice_branch(
    db: &mut PgConnection,
    invoice_id: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT COALESCE(issuing_branch_id, branch_id) FROM invoices WHERE id = $1",
        invoice_id
    )
    .fetch_one(db)
    .await
}

pub struct DayState {
    pub name: String,
    pub require_opening: bool,
    pub opening_recorded: bool,
    pub closed: bool,
}

/// `None` when the branch does not exist.
pub async fn day_state(
    db: &mut PgConnection,
    branch_id: Uuid,
    date: NaiveDate,
) -> Result<Option<DayState>, sqlx::Error> {
    sqlx::query_as!(
        DayState,
        r#"
        SELECT b.name, b.require_opening,
               EXISTS(SELECT 1 FROM branch_cash_openings o
                      WHERE o.branch_id = b.id AND o.business_date = $2) AS "opening_recorded!",
               EXISTS(SELECT 1 FROM branch_day_closures c
                      WHERE c.branch_id = b.id AND c.business_date = $2
                        AND c.reopened_at IS NULL) AS "closed!"
        FROM branch b WHERE b.id = $1
        "#,
        branch_id,
        date,
    )
    .fetch_optional(db)
    .await
}

pub async fn set_require_opening(
    db: &mut PgConnection,
    branch_id: Uuid,
    require_opening: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE branch SET require_opening = $2 WHERE id = $1",
        branch_id,
        require_opening
    )
    .execute(db)
    .await?;
    Ok(())
}

/// The day's sales and money at one branch. Sales, credits and gift card
/// tender belong to the invoice's branch; payments and refunds to the branch
/// that handled them. One statement, so every ledger is read at one moment.
pub async fn activity(
    db: &mut PgConnection,
    branch_id: Uuid,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
) -> Result<Vec<ActivityRow>, sqlx::Error> {
    sqlx::query_as!(
        ActivityRow,
        r#"
        SELECT e.id AS "id!", e.invoice_id AS "invoice_id!",
               i.invoice_number, i.kind AS invoice_kind,
               e.occurred_at AS "occurred_at!", e.kind AS "kind!", e.method AS "method?",
               (e.amount * 100)::bigint AS "amount_cents!",
               (CASE WHEN e.kind = 'sale' THEN i.taxable_amount ELSE 0 END * 100)::bigint
                   AS "taxable_cents!",
               (CASE WHEN e.kind = 'sale' THEN i.vat_amount ELSE 0 END * 100)::bigint
                   AS "vat_cents!",
               (CASE WHEN e.kind = 'sale' THEN COALESCE((
                    SELECT SUM(line_total) FROM invoice_items
                    WHERE invoice_id = i.id AND kind = 'gift_card'), 0) ELSE 0 END * 100)::bigint
                   AS "gift_sales_cents!"
        FROM (
            SELECT id, id AS invoice_id, invoice_date AS occurred_at, 'sale' AS kind,
                   NULL::text AS method, total_price AS amount,
                   COALESCE(issuing_branch_id, branch_id) AS branch_id
            FROM invoices WHERE invoice_date >= $2 AND invoice_date < $3
            UNION ALL
            SELECT r.id, r.invoice_id, r.created_at, 'credit', NULL, r.amount,
                   COALESCE(i.issuing_branch_id, i.branch_id)
            FROM invoice_returns r JOIN invoices i ON i.id = r.invoice_id
            WHERE r.created_at >= $2 AND r.created_at < $3
            UNION ALL
            SELECT g.id, g.invoice_id, g.redeemed_at, 'gift_card_redemption', 'gift_card', g.amount,
                   COALESCE(i.issuing_branch_id, i.branch_id)
            FROM gift_card_redemptions g JOIN invoices i ON i.id = g.invoice_id
            WHERE g.redeemed_at >= $2 AND g.redeemed_at < $3
            UNION ALL
            SELECT id, invoice_id, paid_at, 'payment', payment_type, amount, branch_id
            FROM invoice_payments WHERE branch_id = $1 AND paid_at >= $2 AND paid_at < $3
            UNION ALL
            SELECT id, invoice_id, created_at, 'refund', payment_type, amount, branch_id
            FROM invoice_refunds WHERE branch_id = $1 AND created_at >= $2 AND created_at < $3
        ) e
        JOIN invoices i ON i.id = e.invoice_id
        WHERE e.branch_id = $1
        ORDER BY e.occurred_at, e.kind, e.id
        "#,
        branch_id,
        start,
        end,
    )
    .fetch_all(db)
    .await
}

/// The opening in force: the last correction, or the original.
pub async fn opening(
    db: &mut PgConnection,
    branch_id: Uuid,
    date: NaiveDate,
) -> Result<Option<Opening>, sqlx::Error> {
    sqlx::query_as!(
        Opening,
        r#"
        SELECT o.id, o.amount::float8 AS "amount!", o.notes, o.supersedes_id,
               o.recorded_at, o.recorded_by
        FROM branch_cash_openings o
        WHERE o.branch_id = $1 AND o.business_date = $2
          AND NOT EXISTS (SELECT 1 FROM branch_cash_openings n WHERE n.supersedes_id = o.id)
        "#,
        branch_id,
        date,
    )
    .fetch_optional(db)
    .await
}

/// The branch and day an opening, expense or closing belongs to.
pub struct DayRef {
    pub branch_id: Uuid,
    pub date: NaiveDate,
}

pub async fn opening_day(db: &mut PgConnection, id: Uuid) -> Result<Option<DayRef>, sqlx::Error> {
    sqlx::query_as!(
        DayRef,
        "SELECT branch_id, business_date AS date FROM branch_cash_openings WHERE id = $1",
        id
    )
    .fetch_optional(db)
    .await
}

pub async fn insert_opening(
    db: &mut PgConnection,
    day: &DayRef,
    amount: f64,
    notes: &str,
    supersedes_id: Option<Uuid>,
    actor: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO branch_cash_openings
            (branch_id, business_date, amount, notes, supersedes_id, recorded_by)
        VALUES ($1, $2, $3::float8, $4, $5, $6)
        "#,
        day.branch_id,
        day.date,
        amount,
        notes,
        supersedes_id,
        actor,
    )
    .execute(db)
    .await?;
    Ok(())
}

pub async fn expenses(
    db: &mut PgConnection,
    branch_id: Uuid,
    date: NaiveDate,
) -> Result<Vec<Expense>, sqlx::Error> {
    sqlx::query_as!(
        Expense,
        r#"
        SELECT id, amount::float8 AS "amount!", payment_type, reason, paid_to, reference,
               recorded_at, recorded_by, voided_at, voided_by, void_reason
        FROM branch_expenses
        WHERE branch_id = $1 AND business_date = $2
        ORDER BY recorded_at, id
        "#,
        branch_id,
        date,
    )
    .fetch_all(db)
    .await
}

pub async fn expense_request_hash(
    db: &mut PgConnection,
    request_id: Uuid,
) -> Result<Option<Vec<u8>>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT request_hash FROM branch_expenses WHERE request_id = $1",
        request_id
    )
    .fetch_optional(db)
    .await
}

pub async fn insert_expense(
    db: &mut PgConnection,
    input: &RecordExpenseInput,
    hash: &[u8],
    actor: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO branch_expenses
            (branch_id, business_date, amount, payment_type, reason, paid_to, reference,
             request_id, request_hash, recorded_by)
        VALUES ($1, $2, $3::float8, $4, $5, $6, $7, $8, $9, $10)
        "#,
        input.branch_id,
        input.date,
        input.amount,
        input.payment_type.as_str(),
        input.reason.trim(),
        input.paid_to.trim(),
        input.reference.trim(),
        input.request_id,
        hash,
        actor,
    )
    .execute(db)
    .await?;
    Ok(())
}

pub async fn expense_day(db: &mut PgConnection, id: Uuid) -> Result<Option<DayRef>, sqlx::Error> {
    sqlx::query_as!(
        DayRef,
        "SELECT branch_id, business_date AS date FROM branch_expenses WHERE id = $1",
        id
    )
    .fetch_optional(db)
    .await
}

/// False when it was already voided.
pub async fn void_expense(
    db: &mut PgConnection,
    id: Uuid,
    reason: &str,
    actor: &str,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query!(
        r#"
        UPDATE branch_expenses
        SET voided_at = clock_timestamp(), voided_by = $3, void_reason = $2
        WHERE id = $1 AND voided_at IS NULL
        "#,
        id,
        reason,
        actor,
    )
    .execute(db)
    .await?;
    Ok(result.rows_affected() == 1)
}

pub struct ClosureRow {
    pub id: Uuid,
    pub counts: Json<Counts>,
    pub comparison: Json<Comparison>,
    pub figures: Json<Figures>,
    pub late: bool,
    pub closed_at: DateTime<Utc>,
    pub closed_by: String,
    pub reopened_at: Option<DateTime<Utc>>,
    pub reopened_by: Option<String>,
    pub reopen_reason: Option<String>,
}

impl ClosureRow {
    pub fn split(self) -> (Closure, Figures) {
        (
            Closure {
                id: self.id,
                late: self.late,
                closed_at: self.closed_at,
                closed_by: self.closed_by,
                counts: self.counts.0,
                comparison: self.comparison.0,
                reopened_at: self.reopened_at,
                reopened_by: self.reopened_by,
                reopen_reason: self.reopen_reason,
            },
            self.figures.0,
        )
    }
}

/// Every closing of the day, reopened ones included, oldest first. At most
/// the last one is still in force.
pub async fn closures(
    db: &mut PgConnection,
    branch_id: Uuid,
    date: NaiveDate,
) -> Result<Vec<ClosureRow>, sqlx::Error> {
    sqlx::query_as!(
        ClosureRow,
        r#"
        SELECT id, counts AS "counts!: Json<Counts>",
               comparison AS "comparison!: Json<Comparison>",
               figures AS "figures!: Json<Figures>",
               late, closed_at, closed_by, reopened_at, reopened_by, reopen_reason
        FROM branch_day_closures
        WHERE branch_id = $1 AND business_date = $2
        ORDER BY closed_at, id
        "#,
        branch_id,
        date,
    )
    .fetch_all(db)
    .await
}

pub async fn insert_closure(
    db: &mut PgConnection,
    input: &CloseDayInput,
    comparison: &Comparison,
    figures: &Figures,
    late: bool,
    actor: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO branch_day_closures
            (branch_id, business_date, counted_cash, counts, comparison, figures, late, closed_by)
        VALUES ($1, $2, $3::float8, $4, $5, $6, $7, $8)
        "#,
        input.branch_id,
        input.date,
        input.counts.actual_cash,
        Json(&input.counts) as _,
        Json(comparison) as _,
        Json(figures) as _,
        late,
        actor,
    )
    .execute(db)
    .await?;
    Ok(())
}

pub async fn closure_day(db: &mut PgConnection, id: Uuid) -> Result<Option<DayRef>, sqlx::Error> {
    sqlx::query_as!(
        DayRef,
        "SELECT branch_id, business_date AS date FROM branch_day_closures WHERE id = $1",
        id
    )
    .fetch_optional(db)
    .await
}

/// False when it was already reopened.
pub async fn reopen(
    db: &mut PgConnection,
    id: Uuid,
    reason: &str,
    actor: &str,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query!(
        r#"
        UPDATE branch_day_closures
        SET reopened_at = clock_timestamp(), reopened_by = $3, reopen_reason = $2
        WHERE id = $1 AND reopened_at IS NULL
        "#,
        id,
        reason,
        actor,
    )
    .execute(db)
    .await?;
    Ok(result.rows_affected() == 1)
}

pub async fn last_closing(
    db: &mut PgConnection,
    branch_id: Uuid,
    before: NaiveDate,
) -> Result<Option<CarriedCash>, sqlx::Error> {
    sqlx::query_as!(
        CarriedCash,
        r#"
        SELECT business_date AS date, counted_cash::float8 AS "amount!"
        FROM branch_day_closures
        WHERE branch_id = $1 AND business_date < $2 AND reopened_at IS NULL
        ORDER BY business_date DESC LIMIT 1
        "#,
        branch_id,
        before,
    )
    .fetch_optional(db)
    .await
}

/// Days before `before` that had an opening, expense, sale or money and have
/// no closing, newest first. Counting starts at the branch's first opening:
/// anything earlier predates this feature being used there.
pub async fn unclosed_dates(
    db: &mut PgConnection,
    branch_id: Uuid,
    zone: &str,
    before: NaiveDate,
) -> Result<Vec<NaiveDate>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        WITH span AS (
            SELECT MIN(business_date) AS first_day,
                   MIN(business_date)::timestamp AT TIME ZONE $2 AS starts,
                   $3::date::timestamp AT TIME ZONE $2 AS ends
            FROM branch_cash_openings WHERE branch_id = $1
        ), days AS (
            SELECT business_date AS day FROM branch_cash_openings WHERE branch_id = $1
            UNION SELECT business_date FROM branch_expenses
                  WHERE branch_id = $1 AND voided_at IS NULL
            UNION SELECT (invoice_date AT TIME ZONE $2)::date FROM invoices, span
                  WHERE COALESCE(issuing_branch_id, branch_id) = $1
                    AND invoice_date >= starts AND invoice_date < ends
            UNION SELECT (paid_at AT TIME ZONE $2)::date FROM invoice_payments, span
                  WHERE branch_id = $1 AND paid_at >= starts AND paid_at < ends
            UNION SELECT (created_at AT TIME ZONE $2)::date FROM invoice_refunds, span
                  WHERE branch_id = $1 AND created_at >= starts AND created_at < ends
        )
        SELECT day AS "day!" FROM days, span
        WHERE day >= first_day AND day < $3
          AND NOT EXISTS (SELECT 1 FROM branch_day_closures c
                          WHERE c.branch_id = $1 AND c.business_date = day
                            AND c.reopened_at IS NULL)
        ORDER BY day DESC
        "#,
        branch_id,
        zone,
        before,
    )
    .fetch_all(db)
    .await
}
