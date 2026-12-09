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
};

use super::{
    repository,
    types::{ItemKind, SetReorderLevelsInput, StockMovement},
};

/// The ledger page, optionally narrowed to one item. An invalid item id is a
/// 400, like any malformed filter value.
pub async fn list_movements(
    state: &AppState,
    params: ListParams,
    item: Option<&str>,
) -> Result<list::Page<StockMovement>, AppError> {
    let params = match item.map(str::trim).filter(|item| !item.is_empty()) {
        Some(item) => params.scoped_eq("itemId", item),
        None => params,
    };
    repository::list_movements(state, &params).await
}

fn two_decimals(value: f64) -> bool {
    ((value * 100.0).round() - value * 100.0).abs() < 1e-6
}

fn valid_quantity(value: f64) -> bool {
    value.is_finite() && (0.0..=99_999_999.99).contains(&value) && two_decimals(value)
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
