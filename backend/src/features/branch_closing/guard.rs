//! What the rest of the app calls before writing a sale or moving money.
//!
//! Writers share an advisory lock per branch and closing takes it exclusively:
//! payments don't wait for each other, but a closing waits for the ones in
//! flight and the ones after it see the day closed. Nothing taking the
//! exclusive lock goes on to lock an invoice, so the two can't deadlock.
use chrono::NaiveDate;
use sqlx::PgConnection;
use uuid::Uuid;

use super::repository;
use crate::{error::AppError, state::AppState};

/// The business day a row stamped `now()` in this transaction falls on. Not
/// the wall clock: a payment that began before midnight is dated before it,
/// however long it waited.
pub(super) async fn business_date(
    state: &AppState,
    db: &mut PgConnection,
) -> Result<NaiveDate, AppError> {
    Ok(repository::transaction_time(db)
        .await?
        .with_timezone(&state.timezone()?)
        .date_naive())
}

/// Refuses a sale, payment or refund at a branch that has closed for the day,
/// or that must record its opening cash first and hasn't.
pub(crate) async fn ensure_open(
    state: &AppState,
    db: &mut PgConnection,
    branch_id: Uuid,
) -> Result<(), AppError> {
    repository::lock_shared(db, branch_id).await?;
    let today = business_date(state, db).await?;
    let day = repository::day_state(db, branch_id, today)
        .await?
        .ok_or_else(|| AppError::BadRequest("Choose an existing branch.".into()))?;
    if day.closed {
        return Err(AppError::Conflict(format!(
            "{} is closed for today. A manager can reopen the day on the Branch Closing page.",
            day.name
        )));
    }
    if day.require_opening && !day.opening_recorded {
        return Err(AppError::Conflict(format!(
            "Save today's opening cash for {} on the Branch Closing page first.",
            day.name
        )));
    }
    Ok(())
}

/// The branch whose drawer a payment or refund goes through: the one staff
/// named, or else the invoice's own. Call after locking the invoice.
pub(crate) async fn money_branch(
    state: &AppState,
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    requested: Option<Uuid>,
) -> Result<Option<Uuid>, AppError> {
    let branch = match requested {
        Some(branch) => {
            crate::features::invoices::service::validate_money_branch(tx, invoice_id, branch)
                .await?;
            Some(branch)
        }
        None => repository::invoice_branch(tx, invoice_id).await?,
    };
    if let Some(branch) = branch {
        ensure_open(state, tx, branch).await?;
    }
    Ok(branch)
}
