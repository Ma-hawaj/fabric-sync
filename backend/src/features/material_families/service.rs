use uuid::Uuid;

use crate::{
    error::AppError,
    features::materials::{
        service::{prices_from_input, validate_receipt},
        types::MaterialPrices,
    },
    list::{self, ListParams},
    state::AppState,
};

use super::{
    repository::{self, UpdateResult},
    types::{CreateMaterialFamilyInput, MaterialFamily, NewColourInput, UpdateMaterialFamilyInput},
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
    actor: &crate::stock_ledger::Actor,
) -> Result<MaterialFamily, AppError> {
    let name = family_name(&input.name)?;
    let prices = prices_from_input(&input.prices)?
        .ok_or_else(|| AppError::BadRequest("enter the family's prices".into()))?;
    let colours = new_colours(&input.colours)?;
    let context =
        crate::stock_ledger::StockContext::new(crate::stock_ledger::Reason::Receipt, actor)
            .note(Some("Opening stock for a new colour"));
    let family_id = repository::create_family(state, &name, &prices, &colours, &context).await?;
    tracing::info!(family_id = %family_id, name = %name, colours = colours.len(), "material family created");
    get_family(state, family_id).await
}

/// A colour ready to insert: name trimmed, SKU blank-as-none, own price
/// validated (`None` follows the family).
pub struct NewColour<'a> {
    pub name: String,
    pub sku: Option<&'a str>,
    pub unit: &'a str,
    pub prices: Option<MaterialPrices>,
    pub input: &'a NewColourInput,
}

fn new_colours(inputs: &[NewColourInput]) -> Result<Vec<NewColour<'_>>, AppError> {
    let mut seen = std::collections::HashSet::new();
    inputs
        .iter()
        .map(|input| {
            let name = input.name.split_whitespace().collect::<Vec<_>>().join(" ");
            if name.is_empty() {
                return Err(AppError::BadRequest("enter a name for every colour".into()));
            }
            validate_receipt(&input.entries)?;
            if !seen.insert(name.to_lowercase()) {
                return Err(AppError::BadRequest(format!(
                    "the colour {name} is listed twice"
                )));
            }
            if input.unit.trim().is_empty() {
                return Err(AppError::BadRequest(format!("enter a unit for {name}")));
            }
            Ok(NewColour {
                sku: input
                    .sku
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                unit: input.unit.trim(),
                prices: prices_from_input(&input.prices)?,
                input,
                name,
            })
        })
        .collect()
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

    fn colour(name: &str) -> NewColourInput {
        serde_json::from_value(serde_json::json!({ "name": name, "unit": "meters" })).unwrap()
    }

    #[test]
    fn new_colours_need_distinct_names() {
        let ok = [colour(" Zabrjad  1 "), colour("Zabrjad 2")];
        let colours = new_colours(&ok).unwrap();
        assert_eq!(colours[0].name, "Zabrjad 1");
        assert!(colours[0].prices.is_none());
        assert!(new_colours(&[colour("Zabrjad 1"), colour("zabrjad 1")]).is_err());
        assert!(new_colours(&[colour("  ")]).is_err());
    }

    #[sqlx::test]
    async fn a_family_is_created_with_its_colours_or_not_at_all(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let store: Uuid =
            sqlx::query_scalar("INSERT INTO branch(name) VALUES('Store') RETURNING id")
                .fetch_one(&pool)
                .await
                .unwrap();
        let input = |store: Uuid| -> CreateMaterialFamilyInput {
            serde_json::from_value(serde_json::json!({
                "name": "Zabrjad",
                "juniorPrice": 25, "normalPrice": 30, "largePrice": 35,
                "colours": [
                    { "name": "Zabrjad 1", "sku": "ZA-1", "unit": "meters",
                      "entries": [{ "locationId": store, "quantity": 12.5 }] },
                    { "name": "Zabrjad 2", "sku": " ", "unit": "meters",
                      "juniorPrice": 35, "normalPrice": 40, "largePrice": 45 },
                ],
            }))
            .unwrap()
        };

        let family = create_family(&state, input(store), &crate::stock_ledger::Actor::default())
            .await
            .unwrap();
        assert_eq!((family.colour_count, family.override_count), (2, 1));
        assert_eq!(family.total_quantity, 12.5);
        let colours: Vec<(String, Option<String>, Option<f64>)> = sqlx::query_as(
            "SELECT name, sku, normal_price::float8 FROM materials WHERE family_id = $1 ORDER BY name",
        )
        .bind(family.id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            colours,
            vec![
                ("Zabrjad 1".into(), Some("ZA-1".into()), None),
                ("Zabrjad 2".into(), None, Some(40.0)),
            ]
        );

        // A colour stocked at a location that doesn't exist rolls the whole
        // family back.
        // Family names are unique ignoring case.
        let mut shouting = input(store);
        shouting.name = "ZABRJAD".into();
        shouting.colours.clear();
        assert!(matches!(
            create_family(&state, shouting, &crate::stock_ledger::Actor::default()).await,
            Err(AppError::Conflict(_))
        ));

        let mut again = input(Uuid::new_v4());
        again.name = "Zabrjad GS".into();
        assert!(
            create_family(&state, again, &crate::stock_ledger::Actor::default())
                .await
                .is_err()
        );
        let families: i64 =
            sqlx::query_scalar("SELECT count(*) FROM material_families WHERE name = 'Zabrjad GS'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(families, 0);
    }
}
