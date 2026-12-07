use uuid::Uuid;

use crate::{
    error::AppError,
    features::materials::service::prices_from_input,
    list::{self, ListParams},
    state::AppState,
};

use super::{
    repository::{self, UpdateResult},
    types::{CreateMaterialFamilyInput, MaterialFamily, UpdateMaterialFamilyInput},
};

pub async fn list_families(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<MaterialFamily>, AppError> {
    repository::list_families(state, params).await
}

async fn get_family(state: &AppState, family_id: Uuid) -> Result<MaterialFamily, AppError> {
    repository::get_family(state, family_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("material family {family_id} not found")))
}

fn family_name(name: &str) -> Result<String, AppError> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(AppError::BadRequest("enter a family name".into()));
    }
    Ok(name)
}

pub async fn create_family(
    state: &AppState,
    input: CreateMaterialFamilyInput,
) -> Result<MaterialFamily, AppError> {
    let name = family_name(&input.name)?;
    let prices = prices_from_input(&input.prices)?
        .ok_or_else(|| AppError::BadRequest("enter the family's prices".into()))?;
    let family_id = repository::create_family(state, &name, &prices).await?;
    tracing::info!(family_id = %family_id, name = %name, "material family created");
    get_family(state, family_id).await
}

pub async fn update_family(
    state: &AppState,
    family_id: Uuid,
    input: UpdateMaterialFamilyInput,
) -> Result<MaterialFamily, AppError> {
    let name = input.name.as_deref().map(family_name).transpose()?;
    let prices = prices_from_input(&input.prices)?;
    match repository::update_family(
        state,
        family_id,
        name.as_deref(),
        prices.as_ref(),
        input.reset_overrides,
    )
    .await?
    {
        UpdateResult::NotFound => Err(AppError::NotFound(format!(
            "material family {family_id} not found"
        ))),
        UpdateResult::Unpriced => Err(AppError::BadRequest(
            "set the family's prices before applying them to every colour".into(),
        )),
        UpdateResult::Updated => {
            tracing::info!(family_id = %family_id, reset_overrides = input.reset_overrides, "material family updated");
            get_family(state, family_id).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn family_names_are_trimmed_and_collapsed() {
        assert_eq!(family_name("  Zabrjad   GS ").unwrap(), "Zabrjad GS");
        assert!(family_name("   ").is_err());
    }
}
