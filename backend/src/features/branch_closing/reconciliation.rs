use super::types::{Activity, Comparison, ComparisonLine, Counts, Figures, LaterChange};
use crate::error::AppError;

/// Counts are kept to the fils, though invoices are priced to two decimals.
/// All arithmetic is on whole fils; floats only cross the API.
pub(super) fn to_fils(value: f64) -> i64 {
    (value * 1000.0).round() as i64
}

pub(super) fn from_fils(value: i64) -> f64 {
    value as f64 / 1000.0
}

pub(super) fn valid_amount(value: f64) -> Result<(), AppError> {
    if !value.is_finite()
        || value.abs() > 99_999_999.999
        || (value * 1000.0 - (value * 1000.0).round()).abs() > 1e-4
    {
        return Err(AppError::BadRequest(
            "Enter a BHD amount with at most three decimal places.".into(),
        ));
    }
    Ok(())
}

pub(super) fn valid_cash(value: f64) -> Result<(), AppError> {
    valid_amount(value)?;
    if value < 0.0 {
        return Err(AppError::BadRequest(
            "An amount of cash cannot be negative.".into(),
        ));
    }
    Ok(())
}

/// Expected against counted, for the three methods staff can count. A coupon
/// is not money in the drawer, so it is reported but never compared.
pub(super) fn compare(figures: &Figures, counts: &Counts) -> Comparison {
    let opening = figures.opening.as_ref().map_or(0.0, |o| o.amount);
    let lines: Vec<_> = [
        ("cash", counts.actual_cash),
        ("benefit", counts.actual_benefit),
        ("card", counts.actual_card),
    ]
    .into_iter()
    .map(|(method, actual)| {
        let tender = figures.tenders.iter().find(|t| t.method == method);
        let recorded = to_fils(tender.map_or(0.0, |t| t.net));
        // An expense paid by Benefit or card leaves the business's account,
        // not the terminal's takings, so only cash ones change what to expect.
        let expected = if method == "cash" {
            to_fils(opening) + recorded - to_fils(tender.map_or(0.0, |t| t.expenses))
                + to_fils(counts.cash_added)
                - to_fils(counts.cash_removed)
        } else {
            recorded
        };
        ComparisonLine {
            method: method.into(),
            recorded: from_fils(recorded),
            expected: from_fils(expected),
            actual: from_fils(to_fils(actual)),
            difference: from_fils(to_fils(actual) - expected),
        }
    })
    .collect();
    Comparison {
        matched: figures.summary.unknown_method_count == 0
            && lines.iter().all(|line| to_fils(line.difference) == 0),
        lines,
    }
}

/// What has been recorded, corrected or removed since a day was closed.
pub(super) fn later_changes(closed: &[Activity], now: &[Activity]) -> Vec<LaterChange> {
    let same = |a: &Activity, b: &Activity| a.id == b.id && a.kind == b.kind;
    let mut changes: Vec<_> = closed
        .iter()
        .filter_map(|before| {
            let after = now.iter().find(|event| same(event, before));
            let unchanged =
                after.is_some_and(|a| a.amount == before.amount && a.method == before.method);
            (!unchanged).then(|| LaterChange {
                before: Some(before.clone()),
                after: after.cloned(),
            })
        })
        .collect();
    changes.extend(
        now.iter()
            .filter(|event| !closed.iter().any(|before| same(before, event)))
            .map(|event| LaterChange {
                before: None,
                after: Some(event.clone()),
            }),
    );
    changes
}
