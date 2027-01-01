use uuid::Uuid;

use crate::{
    error::AppError,
    list::{ListParams, Page},
    state::AppState,
    stock_ledger::{Actor, Reason, StockContext},
};

use super::{
    repository::{self, LineTarget},
    types::{
        ClearedCount, CloseStocktakeInput, ItemKind, SaveCountInput, SheetRow, StartStocktakeInput,
        Stocktake, StocktakePreview,
    },
};

/// Quantities are NUMERIC(10, 2): anything closer than this is the same.
const EPSILON: f64 = 0.005;
/// The largest quantity a NUMERIC(10, 2) stock row holds.
const MAX_QUANTITY: f64 = 99_999_999.99;

fn two_decimals(value: f64) -> bool {
    ((value * 100.0).round() - value * 100.0).abs() < 1e-6
}

fn valid_quantity(value: f64) -> bool {
    value.is_finite() && (0.0..=MAX_QUANTITY).contains(&value) && two_decimals(value)
}

fn clean_note(note: Option<&str>) -> Result<Option<String>, AppError> {
    let note = note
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
    Ok(note)
}

fn not_found() -> AppError {
    AppError::NotFound("stocktake not found".into())
}

fn not_open(status: &str) -> AppError {
    AppError::Conflict(format!("this stocktake is already {status}"))
}

pub async fn list_stocktakes(
    state: &AppState,
    params: &ListParams,
) -> Result<Page<Stocktake>, AppError> {
    repository::list_stocktakes(state.db(), params).await
}

pub async fn get_stocktake(state: &AppState, id: Uuid) -> Result<Stocktake, AppError> {
    repository::get_stocktake(state.db(), id)
        .await?
        .ok_or_else(not_found)
}

/// Opens a draft at a location. A location has at most one open draft — the
/// partial unique index `stocktakes_one_open_per_location` is the rule; the
/// check here only turns it into a readable 409 (a race that slips past the
/// check still meets the index, which is also a 409).
pub async fn start_stocktake(
    state: &AppState,
    input: StartStocktakeInput,
    actor: &Actor,
) -> Result<Stocktake, AppError> {
    let note = clean_note(input.note.as_deref())?;
    let mut tx = state.db().begin().await?;
    if !repository::lock_stock_location(&mut tx, input.location_id).await? {
        return Err(AppError::BadRequest(
            "pick an active location that holds stock".into(),
        ));
    }
    if repository::open_stocktake_at(&mut tx, input.location_id)
        .await?
        .is_some()
    {
        return Err(AppError::Conflict(
            "this location already has a stocktake in progress — continue that one".into(),
        ));
    }
    let id =
        repository::insert_stocktake(&mut tx, input.location_id, note.as_deref(), actor).await?;
    tx.commit().await?;
    tracing::info!(stocktake_id = %id, location_id = %input.location_id, "stocktake started");
    get_stocktake(state, id).await
}

/// One page of a stocktake's sheet, with the client's search and filters
/// ANDed behind the stocktake scope.
pub async fn list_sheet(
    state: &AppState,
    id: Uuid,
    params: ListParams,
) -> Result<Page<SheetRow>, AppError> {
    // A 404 for an unknown stocktake rather than an empty sheet.
    get_stocktake(state, id).await?;
    repository::list_sheet(state.db(), &params.scoped_eq("stocktakeId", id.to_string())).await
}

async fn sheet_row(
    tx: &mut sqlx::PgTransaction<'_>,
    id: Uuid,
    kind: ItemKind,
    item_id: Uuid,
) -> Result<SheetRow, AppError> {
    let params = ListParams::default()
        .scoped_eq("stocktakeId", id.to_string())
        .scoped_eq("itemKind", kind.as_str())
        .scoped_eq("itemId", item_id.to_string());
    repository::list_sheet_in(tx, &params)
        .await?
        .data
        .into_iter()
        .next()
        .ok_or_else(|| AppError::NotFound(format!("{} {item_id} not found", kind.as_str())))
}

/// Saves one item's count, replacing any earlier count of it (by anyone).
/// Each count is its own short transaction, so counting needs no form and
/// loses nothing to a refresh.
pub async fn save_count(
    state: &AppState,
    id: Uuid,
    input: SaveCountInput,
    actor: &Actor,
) -> Result<SheetRow, AppError> {
    if !valid_quantity(input.counted_quantity) {
        return Err(AppError::BadRequest(
            "a counted quantity must be zero or more, with at most two decimal places".into(),
        ));
    }
    let mut tx = state.db().begin().await?;
    let stocktake = repository::lock_stocktake(&mut tx, id, false)
        .await?
        .ok_or_else(not_found)?;
    if stocktake.status != "open" {
        return Err(not_open(&stocktake.status));
    }
    repository::lock_item(&mut tx, id, input.item_id).await?;
    // An unknown item is a foreign-key violation on the line: a 400.
    repository::upsert_line(
        &mut tx,
        id,
        stocktake.location_id,
        input.item_kind,
        input.item_id,
        input.counted_quantity,
        actor,
    )
    .await?;
    repository::bump_version(&mut tx, id, input.item_kind, input.item_id).await?;
    // Read back before committing, while `lock_item` still holds the pair: a
    // clear by someone else straight after the commit can't turn a saved
    // count into a 404 (a retired product leaves the sheet once uncounted),
    // and the row carries exactly this save's version.
    let row = sheet_row(&mut tx, id, input.item_kind, input.item_id).await?;
    tx.commit().await?;
    Ok(row)
}

/// Takes an item's count off the sheet, as if it had never been counted.
/// Answers with the version the clear took, not a row: clearing a retired
/// product with no stock takes it off the sheet altogether, so there may be
/// no row left to return.
pub async fn clear_count(
    state: &AppState,
    id: Uuid,
    kind: ItemKind,
    item_id: Uuid,
) -> Result<ClearedCount, AppError> {
    let mut tx = state.db().begin().await?;
    let stocktake = repository::lock_stocktake(&mut tx, id, false)
        .await?
        .ok_or_else(not_found)?;
    if stocktake.status != "open" {
        return Err(not_open(&stocktake.status));
    }
    repository::lock_item(&mut tx, id, item_id).await?;
    repository::delete_line(&mut tx, id, kind, item_id).await?;
    let version = repository::bump_version(&mut tx, id, kind, item_id).await?;
    tx.commit().await?;
    Ok(ClearedCount {
        line_version: version,
    })
}

/// What confirm does with one resolved line.
#[derive(Debug, PartialEq)]
enum LineOutcome {
    /// Stock taken out after the count leaves less than nothing: the count
    /// can't have been right, so it must be recounted.
    BelowZero,
    /// More arrived after the count than a stock row can hold.
    TooLarge,
    Unchanged,
    /// Set the quantity to the target.
    Adjust,
}

fn line_outcome(line: &LineTarget) -> LineOutcome {
    if line.target < -EPSILON {
        LineOutcome::BelowZero
    } else if line.target > MAX_QUANTITY + EPSILON || line.change.abs() > MAX_QUANTITY + EPSILON {
        // The target itself, or the movement that would record it (stock
        // can already be negative), has to fit NUMERIC(10, 2).
        LineOutcome::TooLarge
    } else if line.change.abs() >= EPSILON {
        LineOutcome::Adjust
    } else {
        LineOutcome::Unchanged
    }
}

/// At most this many item names in a recount message or preview.
const NAMED_ITEMS: usize = 10;

/// "Linen 1, Linen 2 and 3 more".
fn name_list(names: &[&str]) -> String {
    let shown: Vec<&str> = names.iter().take(NAMED_ITEMS).copied().collect();
    let more = names.len() - shown.len();
    match (shown.as_slice(), more) {
        ([only], 0) => (*only).to_owned(),
        (shown, 0) => {
            let (last, rest) = shown.split_last().expect("at least two names");
            format!("{} and {last}", rest.join(", "))
        }
        (shown, more) => format!("{} and {more} more", shown.join(", ")),
    }
}

/// The 409 confirm answers when counts can't be applied, naming the items
/// to recount. `None` when every line can be applied.
fn recount_message(lines: &[LineTarget]) -> Option<String> {
    let named = |outcome: LineOutcome| -> Vec<&str> {
        lines
            .iter()
            .filter(|line| line_outcome(line) == outcome)
            .map(|line| line.name.as_str())
            .collect()
    };
    let below_zero = named(LineOutcome::BelowZero);
    let too_large = named(LineOutcome::TooLarge);
    let mut parts = Vec::new();
    if !below_zero.is_empty() {
        parts.push(format!(
            "recount {}: more was taken out after {} counted than the count found",
            name_list(&below_zero),
            if below_zero.len() == 1 {
                "it was"
            } else {
                "they were"
            },
        ));
    }
    if !too_large.is_empty() {
        parts.push(format!(
            "recount {}: the stock or the change would be larger than {MAX_QUANTITY}",
            name_list(&too_large),
        ));
    }
    if parts.is_empty() {
        return None;
    }
    let message = parts.join("; ");
    let mut chars = message.chars();
    let first = chars
        .next()
        .map(|c| c.to_uppercase().collect::<String>())
        .unwrap_or_default();
    Some(format!("{first}{}, then confirm again.", chars.as_str()))
}

/// Tallies what confirming would do right now, from the same resolution
/// confirm uses (`line_targets`), without locking or writing anything — so
/// staff see how many items will change, and which moved since they were
/// counted, before they confirm. Trading can still move stock between this
/// and confirm, which resolves the lines again under lock.
pub async fn preview_stocktake(state: &AppState, id: Uuid) -> Result<StocktakePreview, AppError> {
    let stocktake = get_stocktake(state, id).await?;
    if stocktake.status != "open" {
        return Err(not_open(&stocktake.status));
    }
    let mut tx = state.db().begin().await?;
    let lines = repository::line_targets(&mut tx, id, stocktake.location_id).await?;
    tx.rollback().await?;
    Ok(StocktakePreview {
        uncounted_items: stocktake.sheet_items - stocktake.counted_items,
        ..tally(&lines)
    })
}

fn tally(lines: &[LineTarget]) -> StocktakePreview {
    let mut preview = StocktakePreview {
        counted_items: lines.len() as i64,
        ..Default::default()
    };
    let mut recount = Vec::new();
    for line in lines {
        if line.movements_after.abs() >= EPSILON {
            preview.moved_items += 1;
        }
        match line_outcome(line) {
            LineOutcome::BelowZero => {
                preview.below_zero_items += 1;
                recount.push(line.name.clone());
            }
            LineOutcome::TooLarge => {
                preview.too_large_items += 1;
                recount.push(line.name.clone());
            }
            LineOutcome::Unchanged => {}
            LineOutcome::Adjust => {
                preview.changing_items += 1;
                match line.kind {
                    ItemKind::Material => preview.material_change += line.change,
                    ItemKind::Product => preview.product_change += line.change,
                }
            }
        }
    }
    recount.truncate(NAMED_ITEMS);
    preview.recount_items = recount;
    // Round the sums back to NUMERIC(10, 2) precision.
    preview.material_change = (preview.material_change * 100.0).round() / 100.0;
    preview.product_change = (preview.product_change * 100.0).round() / 100.0;
    preview
}

/// Applies every count as of when it was taken, in one transaction.
///
/// A count is right at the moment it was taken, not at confirm: over a
/// multi-day count, sales, receipts and transfers keep happening. So each
/// counted item is set to `counted + (movements of it at this location after
/// counted_at)`, read from the ledger. A sale after a line was counted is
/// still deducted; a sale before it is already reflected in the count.
///
/// Locks, in order: the stocktake (exclusive — waits for counts in flight and
/// keeps new ones out), the location, then every counted stock row in a fixed
/// item order. With the rows locked no movement can land on them, so the
/// sums are final. Each line that changes stock writes one `stocktake`
/// movement referencing the stocktake; a line that matches writes nothing.
pub async fn confirm_stocktake(
    state: &AppState,
    id: Uuid,
    input: CloseStocktakeInput,
    actor: &Actor,
) -> Result<Stocktake, AppError> {
    let note = clean_note(input.note.as_deref())?;
    let mut tx = state.db().begin().await?;
    let locked = repository::lock_stocktake(&mut tx, id, true)
        .await?
        .ok_or_else(not_found)?;
    if locked.status != "open" {
        return Err(not_open(&locked.status));
    }
    if !repository::lock_stock_location(&mut tx, locked.location_id).await? {
        return Err(AppError::BadRequest(
            "this location is retired or no longer holds stock".into(),
        ));
    }
    let stocktake = repository::get_stocktake(&mut *tx, id)
        .await?
        .ok_or_else(not_found)?;
    if stocktake.counted_items == 0 {
        return Err(AppError::BadRequest(
            "count at least one item before confirming, or abandon the stocktake".into(),
        ));
    }

    let movement_note = note.as_deref().or(stocktake.note.as_deref());
    let context = StockContext::new(Reason::Stocktake, actor)
        .stocktake(id)
        .note(movement_note);

    repository::ensure_stock_rows(&mut tx, id, locked.location_id, &context).await?;
    repository::lock_counted_stock(&mut tx, id, locked.location_id).await?;
    let lines = repository::line_targets(&mut tx, id, locked.location_id).await?;

    if let Some(message) = recount_message(&lines) {
        return Err(AppError::Conflict(message));
    }

    let mut materials = (Vec::new(), Vec::new());
    let mut products = (Vec::new(), Vec::new());
    let mut line_ids = Vec::with_capacity(lines.len());
    let mut movements_after = Vec::with_capacity(lines.len());
    let mut adjustments = Vec::with_capacity(lines.len());
    for line in &lines {
        let adjust = line_outcome(line) == LineOutcome::Adjust;
        if adjust {
            let (ids, quantities) = match line.kind {
                ItemKind::Material => &mut materials,
                ItemKind::Product => &mut products,
            };
            ids.push(line.item_id);
            quantities.push(line.target);
        }
        line_ids.push(line.line_id);
        movements_after.push(line.movements_after);
        adjustments.push(if adjust { line.change } else { 0.0 });
    }
    let adjusted = (materials.0.len() + products.0.len()) as i32;

    repository::set_material_quantities(
        &mut tx,
        locked.location_id,
        &materials.0,
        &materials.1,
        &context,
    )
    .await?;
    repository::set_product_quantities(
        &mut tx,
        locked.location_id,
        &products.0,
        &products.1,
        &context,
    )
    .await?;
    repository::record_line_results(&mut tx, &line_ids, &movements_after, &adjustments).await?;
    repository::mark_confirmed(
        &mut tx,
        id,
        note.as_deref(),
        actor,
        stocktake.sheet_items as i32,
        lines.len() as i32,
        adjusted,
    )
    .await?;
    tx.commit().await?;
    tracing::info!(
        stocktake_id = %id,
        location_id = %locked.location_id,
        counted = lines.len(),
        adjusted,
        "stocktake confirmed"
    );
    get_stocktake(state, id).await
}

/// Closes a draft without touching stock. Its lines are kept as the record of
/// what was counted.
pub async fn abandon_stocktake(
    state: &AppState,
    id: Uuid,
    input: CloseStocktakeInput,
    actor: &Actor,
) -> Result<Stocktake, AppError> {
    let note = clean_note(input.note.as_deref())?;
    let mut tx = state.db().begin().await?;
    let locked = repository::lock_stocktake(&mut tx, id, true)
        .await?
        .ok_or_else(not_found)?;
    if locked.status != "open" {
        return Err(not_open(&locked.status));
    }
    // Frozen like a confirmed stocktake's, so its progress stops following
    // the catalog.
    let sheet_items = repository::get_stocktake(&mut *tx, id)
        .await?
        .ok_or_else(not_found)?
        .sheet_items;
    repository::mark_abandoned(&mut tx, id, note.as_deref(), actor, sheet_items as i32).await?;
    tx.commit().await?;
    tracing::info!(stocktake_id = %id, "stocktake abandoned");
    get_stocktake(state, id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(target: f64, change: f64) -> LineTarget {
        LineTarget {
            line_id: Uuid::nil(),
            kind: ItemKind::Material,
            item_id: Uuid::nil(),
            name: "Linen".into(),
            movements_after: 0.0,
            target,
            change,
        }
    }

    #[test]
    fn a_change_too_large_to_record_needs_a_recount() {
        // Negative stock: the target fits, but the movement wouldn't.
        assert_eq!(
            line_outcome(&line(MAX_QUANTITY, MAX_QUANTITY + 0.01)),
            LineOutcome::TooLarge
        );
    }

    #[test]
    fn a_recount_message_names_the_items() {
        let named = |name: &str, target: f64| LineTarget {
            name: name.into(),
            ..line(target, target - 5.0)
        };
        assert_eq!(recount_message(&[named("Linen", 5.0)]), None);
        assert_eq!(
            recount_message(&[named("Linen", -1.0), named("Cotton", 5.0)]).as_deref(),
            Some(
                "Recount Linen: more was taken out after it was counted than the count found, \
                 then confirm again."
            )
        );
        let many: Vec<LineTarget> = (1..=12)
            .map(|i| named(&format!("Silk {i}"), -1.0))
            .collect();
        let message = recount_message(&many).unwrap();
        assert!(message.starts_with("Recount Silk 1, Silk 2,"), "{message}");
        assert!(message.contains("Silk 10 and 2 more:"), "{message}");
        assert_eq!(name_list(&["A", "B"]), "A and B");
    }

    #[test]
    fn a_line_adjusts_only_when_its_target_differs() {
        assert_eq!(line_outcome(&line(5.0, 0.0)), LineOutcome::Unchanged);
        assert_eq!(line_outcome(&line(5.0, 0.001)), LineOutcome::Unchanged);
        assert_eq!(line_outcome(&line(5.0, -2.0)), LineOutcome::Adjust);
        assert_eq!(line_outcome(&line(0.0, -3.0)), LineOutcome::Adjust);
        assert_eq!(line_outcome(&line(-1.0, -6.0)), LineOutcome::BelowZero);
        assert_eq!(line_outcome(&line(MAX_QUANTITY, 0.01)), LineOutcome::Adjust);
        assert_eq!(
            line_outcome(&line(MAX_QUANTITY + 0.01, 0.01)),
            LineOutcome::TooLarge
        );
    }

    #[test]
    fn a_preview_tallies_what_confirm_would_do() {
        let mut moved = line(18.0, -2.0);
        moved.movements_after = 2.0;
        let mut product = line(6.0, 1.5);
        product.kind = ItemKind::Product;
        let preview = tally(&[moved, line(5.0, 0.0), line(-1.0, -4.0), product]);
        assert_eq!(
            preview,
            StocktakePreview {
                counted_items: 4,
                uncounted_items: 0,
                changing_items: 2,
                moved_items: 1,
                below_zero_items: 1,
                too_large_items: 0,
                recount_items: vec!["Linen".into()],
                material_change: -2.0,
                product_change: 1.5,
            }
        );
    }

    #[test]
    fn counted_quantities_are_validated() {
        assert!(valid_quantity(0.0));
        assert!(valid_quantity(12.25));
        assert!(!valid_quantity(-1.0));
        assert!(!valid_quantity(1.234));
        assert!(!valid_quantity(f64::NAN));
        assert!(!valid_quantity(100_000_000.0));
    }

    #[test]
    fn notes_are_trimmed_and_bounded() {
        assert_eq!(clean_note(Some("  ")).unwrap(), None);
        assert_eq!(clean_note(Some(" Q4 ")).unwrap().as_deref(), Some("Q4"));
        assert!(clean_note(Some(&"x".repeat(1001))).is_err());
    }
}
