use std::collections::HashSet;

use uuid::Uuid;

use crate::{
    error::AppError,
    features::{
        materials::{service as materials, types::Material},
        products::{service as products, types::Product},
    },
    list::{self, ListParams},
    state::AppState,
    stock_ledger::{Actor, Reason, StockContext},
};

use super::{
    repository,
    types::{
        ConfirmStocktakeInput, ConfirmedStocktake, ItemKind, SetReorderLevelsInput, StockMovement,
        StocktakeLineInput, StocktakeSheetRow,
    },
};

/// The most lines one stocktake may confirm — a whole store's count, with
/// headroom, but bounded so one request can't hold every stock row locked.
const MAX_STOCKTAKE_LINES: usize = 5000;
/// Quantities are NUMERIC(10, 2): anything closer than this is the same.
const EPSILON: f64 = 0.005;

pub async fn list_movements(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<StockMovement>, AppError> {
    repository::list_movements(state, params).await
}

pub async fn stocktake_sheet(
    state: &AppState,
    location_id: Uuid,
) -> Result<Vec<StocktakeSheetRow>, AppError> {
    if !repository::location_holds_stock(state, location_id).await? {
        return Err(AppError::BadRequest(
            "pick a location that holds stock".into(),
        ));
    }
    Ok(repository::stocktake_sheet(state, location_id).await?)
}

fn two_decimals(value: f64) -> bool {
    ((value * 100.0).round() - value * 100.0).abs() < 1e-6
}

fn valid_quantity(value: f64) -> bool {
    value.is_finite() && (0.0..=99_999_999.99).contains(&value) && two_decimals(value)
}

/// Pure so it can be tested without a database.
fn validate_lines(lines: &[StocktakeLineInput]) -> Result<(), AppError> {
    if lines.is_empty() {
        return Err(AppError::BadRequest("count at least one item".into()));
    }
    if lines.len() > MAX_STOCKTAKE_LINES {
        return Err(AppError::BadRequest(format!(
            "a stocktake can confirm at most {MAX_STOCKTAKE_LINES} items"
        )));
    }
    let mut seen = HashSet::new();
    for line in lines {
        if !seen.insert((line.item_kind, line.item_id)) {
            return Err(AppError::BadRequest(
                "a stocktake cannot count the same item twice".into(),
            ));
        }
        if !valid_quantity(line.counted_quantity) {
            return Err(AppError::BadRequest(
                "a counted quantity must be zero or more, with at most two decimal places".into(),
            ));
        }
        if !line.expected_quantity.is_finite() {
            return Err(AppError::BadRequest(
                "an expected quantity is invalid".into(),
            ));
        }
    }
    Ok(())
}

/// What one counted line does once the live quantity is known.
#[derive(Debug, PartialEq)]
enum LineOutcome {
    /// The live quantity no longer matches what the sheet showed.
    Stale,
    Unchanged,
    /// Set the quantity to the count.
    Adjust,
}

fn line_outcome(line: &StocktakeLineInput, live: f64) -> LineOutcome {
    if (live - line.expected_quantity).abs() >= EPSILON {
        LineOutcome::Stale
    } else if (line.counted_quantity - live).abs() >= EPSILON {
        LineOutcome::Adjust
    } else {
        LineOutcome::Unchanged
    }
}

/// Sets every counted item at the location to its count, in one transaction.
///
/// Each line carries the system quantity the sheet showed. If any live
/// quantity has moved since (a sale or delivery during the count), nothing is
/// written and the request is a 409: the variance shown to staff would no
/// longer be the variance applied. Rows are locked in a fixed order so two
/// stocktakes can't deadlock each other.
pub async fn confirm_stocktake(
    state: &AppState,
    mut input: ConfirmStocktakeInput,
    actor: &Actor,
) -> Result<ConfirmedStocktake, AppError> {
    validate_lines(&input.lines)?;
    let note = input
        .note
        .as_deref()
        .map(str::trim)
        .filter(|note| !note.is_empty())
        .map(ToOwned::to_owned);
    if note
        .as_ref()
        .is_some_and(|note| note.chars().count() > 1000)
    {
        return Err(AppError::BadRequest(
            "keep the note under 1000 characters".into(),
        ));
    }
    input
        .lines
        .sort_by_key(|line| (line.item_kind, line.item_id));

    let mut tx = state.db().begin().await?;
    if !repository::lock_stock_location(&mut tx, input.location_id).await? {
        return Err(AppError::BadRequest(
            "pick an active location that holds stock".into(),
        ));
    }

    let mut stale = 0;
    let mut adjust = Vec::new();
    for line in &input.lines {
        let live = match line.item_kind {
            ItemKind::Material => {
                repository::lock_material_quantity(&mut tx, line.item_id, input.location_id).await?
            }
            ItemKind::Product => {
                repository::lock_product_quantity(&mut tx, line.item_id, input.location_id).await?
            }
        }
        .unwrap_or(0.0);
        match line_outcome(line, live) {
            LineOutcome::Stale => stale += 1,
            LineOutcome::Adjust => adjust.push(line),
            LineOutcome::Unchanged => {}
        }
    }
    if stale > 0 {
        return Err(AppError::Conflict(format!(
            "stock changed at {stale} counted item{} since the sheet was loaded — reload it and recount",
            if stale == 1 { "" } else { "s" }
        )));
    }

    let counted = input.lines.len() as i32;
    let adjusted = adjust.len() as i32;
    let id = repository::insert_stocktake(
        &mut tx,
        input.location_id,
        note.as_deref(),
        counted,
        adjusted,
        actor.id.as_deref(),
        actor.name.as_deref(),
    )
    .await?;
    let context = StockContext::new(Reason::Stocktake, actor)
        .stocktake(id)
        .note(note.as_deref());
    for line in adjust {
        match line.item_kind {
            ItemKind::Material => {
                repository::set_material_quantity(
                    &mut tx,
                    line.item_id,
                    input.location_id,
                    line.counted_quantity,
                    &context,
                )
                .await?
            }
            ItemKind::Product => {
                repository::set_product_quantity(
                    &mut tx,
                    line.item_id,
                    input.location_id,
                    line.counted_quantity,
                    &context,
                )
                .await?
            }
        }
    }
    tx.commit().await?;
    tracing::info!(stocktake_id = %id, location_id = %input.location_id, counted, adjusted, "stocktake confirmed");
    Ok(ConfirmedStocktake {
        id,
        counted_lines: counted,
        adjusted_lines: adjusted,
    })
}

fn validate_levels(input: &SetReorderLevelsInput) -> Result<(), AppError> {
    if input.levels.is_empty() || input.levels.len() > 200 {
        return Err(AppError::BadRequest(
            "set between 1 and 200 reorder levels".into(),
        ));
    }
    let mut seen = HashSet::new();
    for level in &input.levels {
        if !seen.insert(level.location_id) {
            return Err(AppError::BadRequest(
                "a location can only have one reorder level".into(),
            ));
        }
        if level
            .reorder_level
            .is_some_and(|value| !valid_quantity(value))
        {
            return Err(AppError::BadRequest(
                "a reorder level must be zero or more, with at most two decimal places".into(),
            ));
        }
    }
    Ok(())
}

async fn write_levels(
    state: &AppState,
    kind: ItemKind,
    item_id: Uuid,
    input: &SetReorderLevelsInput,
) -> Result<(), AppError> {
    validate_levels(input)?;
    let mut tx = state.db().begin().await?;
    for level in &input.levels {
        // Only setting a level can create a stock row, so only then must the
        // location be one that holds stock.
        if level.reorder_level.is_some()
            && !repository::lock_stock_location(&mut tx, level.location_id).await?
        {
            return Err(AppError::BadRequest(
                "pick an active location that holds stock".into(),
            ));
        }
        match kind {
            ItemKind::Material => {
                repository::set_material_reorder_level(
                    &mut tx,
                    item_id,
                    level.location_id,
                    level.reorder_level,
                )
                .await?
            }
            ItemKind::Product => {
                repository::set_product_reorder_level(
                    &mut tx,
                    item_id,
                    level.location_id,
                    level.reorder_level,
                )
                .await?
            }
        }
    }
    tx.commit().await?;
    Ok(())
}

pub async fn set_material_reorder_levels(
    state: &AppState,
    material_id: Uuid,
    input: SetReorderLevelsInput,
) -> Result<Material, AppError> {
    materials::get_material(state, material_id).await?;
    write_levels(state, ItemKind::Material, material_id, &input).await?;
    materials::get_material(state, material_id).await
}

pub async fn set_product_reorder_levels(
    state: &AppState,
    product_id: Uuid,
    input: SetReorderLevelsInput,
) -> Result<Product, AppError> {
    products::get_product(state, product_id).await?;
    write_levels(state, ItemKind::Product, product_id, &input).await?;
    products::get_product(state, product_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::stock::types::ReorderLevelInput;

    fn line(expected: f64, counted: f64) -> StocktakeLineInput {
        StocktakeLineInput {
            item_kind: ItemKind::Material,
            item_id: Uuid::new_v4(),
            expected_quantity: expected,
            counted_quantity: counted,
        }
    }

    #[test]
    fn a_line_adjusts_only_when_the_count_differs_from_an_unmoved_quantity() {
        assert_eq!(
            line_outcome(&line(10.0, 10.0), 10.0),
            LineOutcome::Unchanged
        );
        assert_eq!(line_outcome(&line(10.0, 7.5), 10.0), LineOutcome::Adjust);
        assert_eq!(line_outcome(&line(10.0, 7.5), 9.0), LineOutcome::Stale);
        assert_eq!(line_outcome(&line(0.0, 3.0), 0.0), LineOutcome::Adjust);
    }

    #[test]
    fn counted_quantities_are_validated() {
        assert!(validate_lines(&[]).is_err());
        assert!(validate_lines(&[line(1.0, -1.0)]).is_err());
        assert!(validate_lines(&[line(1.0, 1.005)]).is_err());
        assert!(validate_lines(&[line(f64::NAN, 1.0)]).is_err());
        assert!(validate_lines(&[line(1.0, 0.0), line(1.0, 2.25)]).is_ok());
        let twice = line(1.0, 1.0);
        assert!(validate_lines(&[twice.clone(), twice]).is_err());
    }

    #[test]
    fn reorder_levels_are_validated() {
        let level = |location_id, reorder_level| ReorderLevelInput {
            location_id,
            reorder_level,
        };
        let id = Uuid::new_v4();
        let input = |levels| SetReorderLevelsInput { levels };
        assert!(validate_levels(&input(vec![])).is_err());
        assert!(validate_levels(&input(vec![level(id, Some(-1.0))])).is_err());
        assert!(validate_levels(&input(vec![level(id, None), level(id, Some(1.0))])).is_err());
        assert!(validate_levels(&input(vec![level(id, Some(5.5))])).is_ok());
        assert!(validate_levels(&input(vec![level(id, None)])).is_ok());
    }
}
