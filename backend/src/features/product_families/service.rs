use std::collections::HashSet;

use uuid::Uuid;

use crate::{
    error::AppError,
    features::pricing::service::validate_amount,
    list::{self, ListParams},
    state::AppState,
    stock_ledger::{Actor, Reason, StockContext},
};

use super::{
    repository,
    types::{CreateProductFamilyInput, NewVariantInput, ProductFamily, UpdateProductFamilyInput},
};

pub async fn list_families(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<ProductFamily>, AppError> {
    repository::list_families(state, params).await
}

async fn get_family(state: &AppState, family_id: Uuid) -> Result<ProductFamily, AppError> {
    repository::get_family(state, family_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("product family {family_id} not found")))
}

fn collapsed(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn family_name(name: &str) -> Result<String, AppError> {
    let name = collapsed(name);
    if name.is_empty() {
        return Err(AppError::BadRequest("enter a family name".into()));
    }
    Ok(name)
}

/// A variant ready to insert: name collapsed, SKU blank-as-none, prices and
/// quantities checked.
pub struct NewVariant<'a> {
    pub name: String,
    pub sku: Option<&'a str>,
    pub input: &'a NewVariantInput,
}

fn new_variants(inputs: &[NewVariantInput]) -> Result<Vec<NewVariant<'_>>, AppError> {
    let mut seen = HashSet::new();
    inputs
        .iter()
        .map(|input| {
            let name = collapsed(&input.name);
            if name.is_empty() {
                return Err(AppError::BadRequest(
                    "enter a name for every variant".into(),
                ));
            }
            if !seen.insert(name.to_lowercase()) {
                return Err(AppError::BadRequest(format!(
                    "the variant {name} is listed twice"
                )));
            }
            if let Some(price) = input.unit_price {
                validate_amount(price)?;
            }
            if input.entries.iter().any(|entry| entry.quantity < 0.0) {
                return Err(AppError::BadRequest(
                    "a stock quantity cannot be negative".into(),
                ));
            }
            Ok(NewVariant {
                name,
                sku: input
                    .sku
                    .as_deref()
                    .map(str::trim)
                    .filter(|sku| !sku.is_empty()),
                input,
            })
        })
        .collect()
}

pub async fn create_family(
    state: &AppState,
    input: CreateProductFamilyInput,
    actor: &Actor,
) -> Result<ProductFamily, AppError> {
    let name = family_name(&input.name)?;
    validate_amount(input.unit_price)?;
    let variants = new_variants(&input.variants)?;
    let context =
        StockContext::new(Reason::Receipt, actor).note(Some("Opening stock for a new product"));
    let family_id =
        repository::create_family(state, &name, input.unit_price, &variants, &context).await?;
    tracing::info!(family_id = %family_id, name = %name, variants = variants.len(), "product family created");
    get_family(state, family_id).await
}

pub async fn update_family(
    state: &AppState,
    family_id: Uuid,
    input: UpdateProductFamilyInput,
) -> Result<ProductFamily, AppError> {
    let name = input.name.as_deref().map(family_name).transpose()?;
    if let Some(price) = input.unit_price {
        validate_amount(price)?;
    }
    if !repository::update_family(
        state,
        family_id,
        name.as_deref(),
        input.unit_price,
        input.reset_overrides,
    )
    .await?
    {
        return Err(AppError::NotFound(format!(
            "product family {family_id} not found"
        )));
    }
    tracing::info!(family_id = %family_id, reset_overrides = input.reset_overrides, "product family updated");
    get_family(state, family_id).await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn variant(name: &str) -> NewVariantInput {
        serde_json::from_value(json!({ "name": name })).unwrap()
    }

    #[test]
    fn new_variants_need_distinct_names() {
        let ok = [variant(" Shemagh  S "), variant("Shemagh M")];
        assert_eq!(new_variants(&ok).unwrap()[0].name, "Shemagh S");
        assert!(new_variants(&[variant("Shemagh S"), variant("shemagh s")]).is_err());
        assert!(new_variants(&[variant(" ")]).is_err());
    }

    #[sqlx::test]
    async fn a_family_prices_its_variants_unless_they_have_their_own(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let store: Uuid =
            sqlx::query_scalar("INSERT INTO branch(name) VALUES('Store') RETURNING id")
                .fetch_one(&pool)
                .await
                .unwrap();
        let input: CreateProductFamilyInput = serde_json::from_value(json!({
            "name": "Shemagh",
            "unitPrice": 20,
            "variants": [
                { "name": "Shemagh S", "sku": "SH-S",
                  "entries": [{ "locationId": store, "quantity": 4 }] },
                { "name": "Shemagh XL", "sku": " ", "unitPrice": 24 },
            ],
        }))
        .unwrap();
        let family = create_family(&state, input, &Actor::default())
            .await
            .unwrap();
        assert_eq!((family.variant_count, family.override_count), (2, 1));
        assert_eq!(family.total_quantity, 4.0);

        let prices = || async {
            sqlx::query_as::<_, (String, f64, bool)>(
                "SELECT p.name, COALESCE(p.unit_price, f.unit_price)::float8,
                        p.unit_price IS NOT NULL
                 FROM products p JOIN product_families f ON f.id = p.family_id
                 ORDER BY p.name",
            )
            .fetch_all(&pool)
            .await
            .unwrap()
        };
        assert_eq!(
            prices().await,
            vec![
                ("Shemagh S".into(), 20.0, false),
                ("Shemagh XL".into(), 24.0, true),
            ]
        );

        // Repricing the family moves the variant that follows it; resetting
        // overrides moves the other one too.
        let update = |value| serde_json::from_value::<UpdateProductFamilyInput>(value).unwrap();
        update_family(&state, family.id, update(json!({ "unitPrice": 22 })))
            .await
            .unwrap();
        assert_eq!(prices().await[0].1, 22.0);
        assert_eq!(prices().await[1].1, 24.0);
        let family = update_family(&state, family.id, update(json!({ "resetOverrides": true })))
            .await
            .unwrap();
        assert_eq!(family.override_count, 0);
        assert_eq!(prices().await[1].1, 22.0);

        // The grouped table pages by family, with the variants nested, and
        // a search for a variant's SKU finds its family.
        sqlx::query("INSERT INTO products(name,unit_price) VALUES('Cap',5)")
            .execute(&pool)
            .await
            .unwrap();
        let params = |value: serde_json::Value| {
            let raw: crate::list::RawListParams = serde_json::from_value(value).unwrap();
            crate::list::parse(raw).unwrap()
        };
        let page = crate::features::products::service::list_groups(
            &state,
            &params(json!({ "perPage": 10 })),
        )
        .await
        .unwrap();
        let rows: Vec<(&str, &str, usize)> = page
            .data
            .iter()
            .map(|row| (row.kind.as_str(), row.name.as_str(), row.variants.len()))
            .collect();
        assert_eq!(rows, vec![("product", "Cap", 0), ("family", "Shemagh", 2)]);
        assert_eq!(page.data[1].total_quantity, 4.0);
        let found = crate::features::products::service::list_groups(
            &state,
            &params(json!({
                "perPage": 10,
                "filters": json!([
                    { "id": "name", "value": "SH-S", "variant": "text", "operator": "iLike" }
                ])
                .to_string(),
            })),
        )
        .await
        .unwrap();
        assert_eq!(found.data.len(), 1);
        assert_eq!(found.data[0].name, "Shemagh");

        // Names are unique ignoring case.
        let shouting: CreateProductFamilyInput =
            serde_json::from_value(json!({ "name": "SHEMAGH", "unitPrice": 1 })).unwrap();
        assert!(matches!(
            create_family(&state, shouting, &Actor::default()).await,
            Err(AppError::Conflict(_))
        ));
    }
}
