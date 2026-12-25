use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    guard::business_date,
    reconciliation::{compare, from_fils, later_changes, to_fils, valid_amount, valid_cash},
    repository::{self, DayRef},
    types::*,
};
use crate::{
    error::AppError,
    idempotency::{request_hash, verify_request_hash},
    state::AppState,
};

const MAX_NOTES: usize = 2000;
const MAX_REASON: usize = 1000;
const MAX_SHORT_TEXT: usize = 200;
/// Enough to act on; a branch this far behind needs a conversation, not a list.
const MAX_UNCLOSED_SHOWN: usize = 14;

fn bad_request(message: impl Into<String>) -> AppError {
    AppError::BadRequest(message.into())
}

fn within(value: &str, maximum: usize, what: &str) -> Result<(), AppError> {
    if value.chars().count() > maximum {
        return Err(bad_request(format!(
            "Keep {what} within {maximum} characters."
        )));
    }
    Ok(())
}

fn required_reason(reason: &str) -> Result<&str, AppError> {
    let reason = reason.trim();
    if reason.is_empty() {
        return Err(bad_request("Enter a reason."));
    }
    within(reason, MAX_REASON, "the reason")?;
    Ok(reason)
}

/// The instants a business day covers. A zone can skip midnight, in which case
/// the day starts at its first real minute.
fn day_bounds(date: NaiveDate, zone: Tz) -> Result<(DateTime<Utc>, DateTime<Utc>), AppError> {
    let start = |day: NaiveDate| {
        (0..240)
            .find_map(|minute| {
                zone.from_local_datetime(&day.and_hms_opt(minute / 60, minute % 60, 0)?)
                    .earliest()
            })
            .map(|at| at.with_timezone(&Utc))
            .ok_or_else(|| bad_request("Choose a valid date."))
    };
    let next = date
        .succ_opt()
        .ok_or_else(|| bad_request("Choose a valid date."))?;
    Ok((start(date)?, start(next)?))
}

fn assemble(
    rows: Vec<ActivityRow>,
    opening: Option<Opening>,
    carried_cash: Option<CarriedCash>,
    expenses: Vec<Expense>,
) -> Figures {
    let money = |cents: i64| cents as f64 / 100.0;
    let methods = ["cash", "benefit", "card", "coupon", "unknown"];
    // Invoice payments, repair payments and refunds per method, in cents.
    let mut totals = [[0i64; 3]; 5];
    let [mut sales, mut taxable, mut vat, mut gift_sales, mut credits, mut redeemed, mut restored] =
        [0i64; 7];
    let mut summary = Summary::default();
    let mut activity = Vec::with_capacity(rows.len());
    for row in rows {
        let method = methods
            .iter()
            .position(|name| Some(*name) == row.method.as_deref())
            .unwrap_or(4);
        match row.kind.as_str() {
            "sale" => {
                summary.invoice_count += 1;
                sales += row.amount_cents;
                taxable += row.taxable_cents;
                vat += row.vat_cents;
                gift_sales += row.gift_sales_cents;
            }
            "credit" => credits += row.amount_cents,
            "gift_card_redemption" => redeemed += row.amount_cents,
            "refund" if row.method.as_deref() == Some("gift_card") => restored += row.amount_cents,
            "refund" => totals[method][2] += row.amount_cents,
            _ => {
                if method == 4 {
                    summary.unknown_method_count += 1;
                }
                totals[method][usize::from(row.invoice_kind == "repair")] += row.amount_cents;
            }
        }
        activity.push(Activity {
            id: row.id,
            invoice_id: row.invoice_id,
            invoice_number: row.invoice_number,
            invoice_kind: row.invoice_kind,
            occurred_at: row.occurred_at,
            kind: row.kind,
            method: row.method,
            amount: money(row.amount_cents),
        });
    }
    summary.invoice_total = money(sales);
    summary.taxable_amount = money(taxable);
    summary.vat_amount = money(vat);
    summary.gift_card_sales = money(gift_sales);
    summary.credits = money(credits);
    summary.gift_card_redemptions = money(redeemed);
    summary.gift_card_refunds = money(restored);
    let tenders = methods
        .into_iter()
        .zip(totals)
        // Only imports lack a method; an empty row would just raise questions.
        .filter(|(method, sums)| *method != "unknown" || sums.iter().any(|sum| *sum != 0))
        .map(|(method, [invoices, repairs, refunds])| Tender {
            method: method.into(),
            invoice_payments: money(invoices),
            repair_payments: money(repairs),
            refunds: money(refunds),
            net: money(invoices + repairs - refunds),
            expenses: from_fils(
                expenses
                    .iter()
                    .filter(|e| e.voided_at.is_none() && e.payment_type == method)
                    .map(|e| to_fils(e.amount))
                    .sum(),
            ),
        })
        .collect();
    Figures {
        opening,
        carried_cash,
        expenses,
        summary,
        tenders,
        activity,
    }
}

async fn load_figures(
    db: &mut PgConnection,
    branch_id: Uuid,
    date: NaiveDate,
    zone: Tz,
) -> Result<Figures, AppError> {
    let (start, end) = day_bounds(date, zone)?;
    let rows = repository::activity(db, branch_id, start, end).await?;
    let opening = repository::opening(db, branch_id, date).await?;
    let carried = carried_cash(db, branch_id, date, zone).await?;
    let expenses = repository::expenses(db, branch_id, date).await?;
    Ok(assemble(rows, opening, carried, expenses))
}

/// The cash the last closing left, when nothing has moved since. With an
/// uncounted day in between there is nothing trustworthy to compare with.
async fn carried_cash(
    db: &mut PgConnection,
    branch_id: Uuid,
    date: NaiveDate,
    zone: Tz,
) -> Result<Option<CarriedCash>, AppError> {
    let Some(last) = repository::last_closing(db, branch_id, date).await? else {
        return Ok(None);
    };
    let unclosed = repository::unclosed_dates(db, branch_id, zone.name(), date).await?;
    Ok(unclosed.iter().all(|day| *day < last.date).then_some(last))
}

fn fingerprint(branch_id: Uuid, date: NaiveDate, figures: &Figures) -> String {
    hex::encode(request_hash(
        "branch.closing.figures.v1",
        branch_id,
        &serde_json::json!([date, figures]),
    ))
}

pub async fn report(
    state: &AppState,
    branch_id: Uuid,
    date: Option<NaiveDate>,
) -> Result<Report, AppError> {
    let zone = state.timezone()?;
    let mut tx = state.db().begin().await?;
    // The figures come from several statements that have to agree.
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let today = business_date(state, &mut tx).await?;
    let date = date.unwrap_or(today);
    let branch = repository::day_state(&mut tx, branch_id, date)
        .await?
        .ok_or_else(|| AppError::NotFound("branch not found".into()))?;
    let live = load_figures(&mut tx, branch_id, date, zone).await?;
    let mut unclosed_dates =
        repository::unclosed_dates(&mut tx, branch_id, zone.name(), today).await?;
    unclosed_dates.retain(|day| *day != date);
    unclosed_dates.truncate(MAX_UNCLOSED_SHOWN);

    let mut closure = None;
    let mut reopened = Vec::new();
    for row in repository::closures(&mut tx, branch_id, date).await? {
        let (closing, figures) = row.split();
        if closing.reopened_at.is_some() {
            reopened.push(closing);
        } else {
            closure = Some((closing, figures));
        }
    }
    tx.commit().await?;

    let (figures, closure, changes, revised_comparison) = match closure {
        None => (live, None, Vec::new(), None),
        Some((closing, saved)) => {
            let changes = later_changes(&saved.activity, &live.activity);
            let revised = Some(compare(&live, &closing.counts))
                .filter(|now| !changes.is_empty() && *now != closing.comparison);
            (saved, Some(closing), changes, revised)
        }
    };
    Ok(Report {
        branch_id,
        branch_name: branch.name,
        date,
        business_date: today,
        timezone: zone.name().into(),
        generated_at: Utc::now(),
        fingerprint: fingerprint(branch_id, date, &figures),
        figures,
        closure,
        later_changes: changes,
        revised_comparison,
        reopened,
        unclosed_dates,
    })
}

pub async fn status(state: &AppState, branch_id: Uuid) -> Result<DayStatus, AppError> {
    let mut db = state.db().acquire().await?;
    day_status(state, &mut db, branch_id).await
}

async fn day_status(
    state: &AppState,
    db: &mut PgConnection,
    branch_id: Uuid,
) -> Result<DayStatus, AppError> {
    let date = business_date(state, db).await?;
    let day = repository::day_state(db, branch_id, date)
        .await?
        .ok_or_else(|| AppError::NotFound("branch not found".into()))?;
    Ok(DayStatus {
        branch_id,
        branch_name: day.name,
        date,
        require_opening: day.require_opening,
        opening_recorded: day.opening_recorded,
        closed: day.closed,
    })
}

pub async fn update_settings(
    state: &AppState,
    input: UpdateSettingsInput,
) -> Result<DayStatus, AppError> {
    let mut tx = state.db().begin().await?;
    repository::set_require_opening(&mut tx, input.branch_id, input.require_opening).await?;
    let result = day_status(state, &mut tx, input.branch_id).await?;
    tx.commit().await?;
    Ok(result)
}

/// Locks the branch and checks its day can still be written to: any day up to
/// today, until it is closed. Returns today.
async fn lock_open_day(
    state: &AppState,
    db: &mut PgConnection,
    day: &DayRef,
) -> Result<NaiveDate, AppError> {
    repository::lock_exclusive(db, day.branch_id).await?;
    let today = business_date(state, db).await?;
    if day.date > today {
        return Err(bad_request("Choose today or an earlier day."));
    }
    let branch = repository::day_state(db, day.branch_id, day.date)
        .await?
        .ok_or_else(|| AppError::NotFound("branch not found".into()))?;
    if branch.closed {
        return Err(AppError::Conflict(format!(
            "{} is already closed for {}. A manager can reopen it.",
            branch.name, day.date
        )));
    }
    Ok(today)
}

pub async fn save_opening(
    state: &AppState,
    input: SaveOpeningInput,
    actor: &str,
) -> Result<(), AppError> {
    valid_cash(input.amount)?;
    let notes = input.notes.trim();
    within(notes, MAX_NOTES, "the notes")?;
    let day = DayRef {
        branch_id: input.branch_id,
        date: input.date,
    };
    let mut tx = state.db().begin().await?;
    lock_open_day(state, &mut tx, &day).await?;
    if repository::opening(&mut tx, day.branch_id, day.date)
        .await?
        .is_some()
    {
        return Err(AppError::Conflict(
            "Opening cash is already saved for this day. A manager can correct it.".into(),
        ));
    }
    let carried = carried_cash(&mut tx, day.branch_id, day.date, state.timezone()?).await?;
    if let Some(carried) = carried.filter(|c| to_fils(c.amount) != to_fils(input.amount)) {
        if notes.is_empty() {
            return Err(bad_request(format!(
                "The closing on {} left BHD {:.3} in the drawer. Explain the difference in the notes.",
                carried.date, carried.amount
            )));
        }
    }
    repository::insert_opening(&mut tx, &day, input.amount, notes, None, actor).await?;
    tx.commit().await?;
    tracing::info!(branch_id = %day.branch_id, date = %day.date, "opening cash saved");
    Ok(())
}

pub async fn correct_opening(
    state: &AppState,
    id: Uuid,
    input: CorrectOpeningInput,
    actor: &str,
) -> Result<(), AppError> {
    valid_cash(input.amount)?;
    let reason = required_reason(&input.notes)?;
    let mut tx = state.db().begin().await?;
    let day = repository::opening_day(&mut tx, id)
        .await?
        .ok_or_else(|| AppError::NotFound("opening cash not found".into()))?;
    lock_open_day(state, &mut tx, &day).await?;
    let current = repository::opening(&mut tx, day.branch_id, day.date).await?;
    if current.map(|opening| opening.id) != Some(id) {
        return Err(AppError::Conflict(
            "Opening cash was corrected meanwhile. Refresh and check it.".into(),
        ));
    }
    repository::insert_opening(&mut tx, &day, input.amount, reason, Some(id), actor).await?;
    tx.commit().await?;
    tracing::info!(branch_id = %day.branch_id, date = %day.date, "opening cash corrected");
    Ok(())
}

pub async fn record_expense(
    state: &AppState,
    input: RecordExpenseInput,
    actor: &str,
) -> Result<(), AppError> {
    valid_cash(input.amount)?;
    if to_fils(input.amount) == 0 {
        return Err(bad_request("Enter an expense greater than zero."));
    }
    required_reason(&input.reason)?;
    within(&input.paid_to, MAX_SHORT_TEXT, "the payee")?;
    within(&input.reference, MAX_SHORT_TEXT, "the reference")?;
    let hash = request_hash("branch.expense.v1", input.branch_id, &input);
    let day = DayRef {
        branch_id: input.branch_id,
        date: input.date,
    };
    let mut tx = state.db().begin().await?;
    // A retry has to find the first save, which may since have been closed over.
    repository::lock_exclusive(&mut tx, day.branch_id).await?;
    if let Some(saved) = repository::expense_request_hash(&mut tx, input.request_id).await? {
        return verify_request_hash(&saved, &hash);
    }
    lock_open_day(state, &mut tx, &day).await?;
    repository::insert_expense(&mut tx, &input, &hash, actor).await?;
    tx.commit().await?;
    tracing::info!(branch_id = %day.branch_id, date = %day.date, amount = input.amount, "expense recorded");
    Ok(())
}

pub async fn void_expense(
    state: &AppState,
    id: Uuid,
    reason: &str,
    actor: &str,
) -> Result<(), AppError> {
    let reason = required_reason(reason)?;
    let mut tx = state.db().begin().await?;
    let day = repository::expense_day(&mut tx, id)
        .await?
        .ok_or_else(|| AppError::NotFound("expense not found".into()))?;
    lock_open_day(state, &mut tx, &day).await?;
    if !repository::void_expense(&mut tx, id, reason, actor).await? {
        return Err(AppError::Conflict("This expense is already voided.".into()));
    }
    tx.commit().await?;
    tracing::info!(expense_id = %id, "expense voided");
    Ok(())
}

pub async fn close_day(
    state: &AppState,
    mut input: CloseDayInput,
    actor: &str,
) -> Result<(), AppError> {
    let counts = &mut input.counts;
    for amount in [counts.cash_added, counts.cash_removed, counts.actual_cash] {
        valid_cash(amount)?;
    }
    // Refunds can exceed receipts, so a terminal's net can be negative.
    valid_amount(counts.actual_benefit)?;
    valid_amount(counts.actual_card)?;
    counts.notes = counts.notes.trim().to_string();
    counts.removal_reference = counts.removal_reference.trim().to_string();
    within(&counts.notes, MAX_NOTES, "the notes")?;
    within(
        &counts.removal_reference,
        MAX_SHORT_TEXT,
        "the deposit reference",
    )?;

    let day = DayRef {
        branch_id: input.branch_id,
        date: input.date,
    };
    let mut tx = state.db().begin().await?;
    let today = lock_open_day(state, &mut tx, &day).await?;
    let figures = load_figures(&mut tx, day.branch_id, day.date, state.timezone()?).await?;
    if figures.opening.is_none() {
        return Err(bad_request("Save the day's opening cash before closing."));
    }
    if fingerprint(day.branch_id, day.date, &figures) != input.fingerprint {
        return Err(AppError::Conflict(
            "Something was recorded since this page loaded. Refresh and check the totals before closing.".into(),
        ));
    }
    let comparison = compare(&figures, &input.counts);
    let late = day.date < today;
    if input.counts.notes.is_empty() {
        if !comparison.matched {
            return Err(bad_request("Explain the difference in the closing notes."));
        }
        if to_fils(input.counts.cash_added) != 0 {
            return Err(bad_request(
                "Say where the added cash came from in the closing notes.",
            ));
        }
        if late {
            return Err(bad_request(
                "Explain in the closing notes why this day is being closed late.",
            ));
        }
    }
    repository::insert_closure(&mut tx, &input, &comparison, &figures, late, actor).await?;
    tx.commit().await?;
    tracing::info!(branch_id = %day.branch_id, date = %day.date, matched = comparison.matched, late, "branch day closed");
    Ok(())
}

/// Puts a closed day back to open, keeping the closing it undoes on record.
pub async fn reopen_day(
    state: &AppState,
    id: Uuid,
    reason: &str,
    actor: &str,
) -> Result<(), AppError> {
    let reason = required_reason(reason)?;
    let mut tx = state.db().begin().await?;
    let day = repository::closure_day(&mut tx, id)
        .await?
        .ok_or_else(|| AppError::NotFound("closing not found".into()))?;
    repository::lock_exclusive(&mut tx, day.branch_id).await?;
    if !repository::reopen(&mut tx, id, reason, actor).await? {
        return Err(AppError::Conflict("This day is already reopened.".into()));
    }
    tx.commit().await?;
    tracing::info!(branch_id = %day.branch_id, date = %day.date, "branch day reopened");
    Ok(())
}
