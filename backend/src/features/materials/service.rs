use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ListParams},
    state::AppState,
    stock_ledger::{Actor, Reason, StockContext},
};

use super::{
    repository,
    types::{
        AddStockInput, CreateMaterialInput, Material, MaterialGroup, MaterialPrices, PriceInput,
        StockEntryInput, TransferStockInput, UpdateMaterialInput,
    },
};

pub async fn list_materials(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<Material>, AppError> {
    repository::list_materials(state, params).await
}

/// The grouped inventory table. Pages over families and ungrouped
/// materials first, then loads the colours of just that page's families — the
/// same paginate-then-enrich shape as `orders::service::list_orders`.
pub async fn list_groups(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<MaterialGroup>, AppError> {
    let mut page = repository::list_groups(state, params).await?;
    let family_ids: Vec<Uuid> = page.data.iter().filter_map(|row| row.family_id).collect();
    let mut colours = repository::colours_of(state, &family_ids).await?;
    for row in &mut page.data {
        if let Some(family_id) = row.family_id {
            let (mine, rest): (Vec<_>, Vec<_>) = colours
                .into_iter()
                .partition(|colour| colour.family_id == Some(family_id));
            row.colours = mine;
            colours = rest;
        }
    }
    Ok(page)
}

pub async fn get_material(state: &AppState, material_id: Uuid) -> Result<Material, AppError> {
    repository::get_material(state, material_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("material {material_id} not found")))
}

/// Stock arriving can't be negative — that would take stock off while the
/// ledger records it as received. Removals go through `remove_stock`. Zero
/// is allowed: it changes nothing and records no movement. Shared with
/// `material_families`, whose new colours carry opening stock too.
pub(crate) fn validate_receipt(entries: &[StockEntryInput]) -> Result<(), AppError> {
    if entries
        .iter()
        .any(|entry| !entry.quantity.is_finite() || entry.quantity < 0.0)
    {
        return Err(AppError::BadRequest(
            "a stock quantity cannot be negative".to_string(),
        ));
    }
    Ok(())
}

pub async fn create_material(
    state: &AppState,
    input: CreateMaterialInput,
    actor: &Actor,
) -> Result<Material, AppError> {
    validate_receipt(&input.entries)?;
    let prices = colour_prices(state, input.family_id, &input.prices).await?;
    // Blank means "no SKU": stored as NULL so it never collides with another
    // blank under the unique constraint.
    let sku = input
        .sku
        .as_deref()
        .map(str::trim)
        .filter(|sku| !sku.is_empty());
    let material_id = repository::create_material(
        state,
        &input.name,
        sku,
        &input.unit,
        input.family_id,
        prices.as_ref(),
        &input.entries,
        &StockContext::new(Reason::Receipt, actor).note(Some("Opening stock for a new material")),
    )
    .await?;

    tracing::info!(material_id = %material_id, name = %input.name, "material created");

    Ok(repository::get_material(state, material_id)
        .await?
        .expect("material was just created"))
}

/// Turns the three optional wire prices into all-or-nothing tier prices,
/// validating each amount. Shared with `material_families`, whose prices
/// follow the same rules.
pub(crate) fn prices_from_input(input: &PriceInput) -> Result<Option<MaterialPrices>, AppError> {
    match (input.junior_price, input.normal_price, input.large_price) {
        (None, None, None) => Ok(None),
        (Some(junior_price), Some(normal_price), Some(large_price)) => {
            for value in [junior_price, normal_price, large_price] {
                crate::features::pricing::service::validate_amount(value)?;
            }
            Ok(Some(MaterialPrices {
                junior_price,
                normal_price,
                large_price,
            }))
        }
        _ => Err(AppError::BadRequest(
            "enter the junior, normal and large prices together".into(),
        )),
    }
}

/// A colour in a family may leave its prices out and follow the family's;
/// an ungrouped material has nothing to fall back on, so it must price itself,
/// and so must a colour whose family has no price yet.
async fn colour_prices(
    state: &AppState,
    family_id: Option<Uuid>,
    input: &PriceInput,
) -> Result<Option<MaterialPrices>, AppError> {
    let prices = prices_from_input(input)?;
    if prices.is_some() {
        return Ok(prices);
    }
    let Some(family_id) = family_id else {
        return Err(AppError::BadRequest(
            "enter prices, or pick a family for this material to take its price from".into(),
        ));
    };
    match repository::family_is_priced(state, family_id).await? {
        None => Err(AppError::BadRequest(format!(
            "material family {family_id} not found"
        ))),
        Some(false) => Err(AppError::BadRequest(
            "this family has no price yet: enter this colour's own prices, or price the family first".into(),
        )),
        Some(true) => Ok(None),
    }
}

pub async fn update_material(
    state: &AppState,
    id: Uuid,
    mut input: UpdateMaterialInput,
) -> Result<Material, AppError> {
    let prices = colour_prices(state, input.family_id, &input.prices).await?;
    input.name = input.name.trim().to_string();
    input.unit = input.unit.trim().to_string();
    if input.name.is_empty() || input.unit.is_empty() {
        return Err(AppError::BadRequest(
            "material name and unit cannot be empty".into(),
        ));
    }
    input.sku = input
        .sku
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if !repository::update_material(state, id, &input, prices.as_ref()).await? {
        return Err(AppError::NotFound(format!("material {id} not found")));
    }
    get_material(state, id).await
}

fn validate_transfer(input: &TransferStockInput) -> Result<(), AppError> {
    if input.from_location_id == input.to_location_id {
        return Err(AppError::BadRequest(
            "pick different source and destination locations".into(),
        ));
    }
    if input.quantity < 0.01
        || crate::features::pricing::service::validate_amount(input.quantity).is_err()
    {
        return Err(AppError::BadRequest(
            "move a quantity of at least 0.01 with at most two decimal places".into(),
        ));
    }
    Ok(())
}

pub async fn transfer_stock(
    state: &AppState,
    id: Uuid,
    input: TransferStockInput,
    actor: &Actor,
) -> Result<Material, AppError> {
    validate_transfer(&input)?;
    use repository::TransferResult;
    match repository::transfer_stock(state.db(), id, &input, actor).await? {
        TransferResult::MissingMaterial => {
            return Err(AppError::NotFound(format!("material {id} not found")))
        }
        TransferResult::InvalidDestination => {
            return Err(AppError::BadRequest(
                "pick an active destination that holds stock".into(),
            ))
        }
        TransferResult::InsufficientStock => {
            return Err(AppError::BadRequest(
                "not enough material at the source location".into(),
            ))
        }
        TransferResult::Transferred => {}
    }
    tracing::info!(material_id = %id, from = %input.from_location_id, to = %input.to_location_id, quantity = input.quantity, "material stock moved");
    get_material(state, id).await
}

pub async fn add_stock(
    state: &AppState,
    material_id: Uuid,
    input: AddStockInput,
    actor: &Actor,
) -> Result<Material, AppError> {
    if repository::get_material(state, material_id)
        .await?
        .is_none()
    {
        return Err(AppError::NotFound(format!(
            "material {material_id} not found"
        )));
    }

    validate_receipt(&input.entries)?;
    let context = StockContext::new(Reason::Receipt, actor).note(input.note.as_deref());
    repository::add_stock(state, material_id, &input.entries, &context).await?;

    let total_added: f64 = input.entries.iter().map(|entry| entry.quantity).sum();
    tracing::info!(
        material_id = %material_id,
        locations = input.entries.len(),
        quantity_added = total_added,
        "material stock added"
    );

    Ok(repository::get_material(state, material_id)
        .await?
        .expect("material was just confirmed to exist"))
}

// Taking stock off has to name a positive amount — zero removes nothing and
// a negative amount would add stock through the back door. Pure, so it can
// be tested without a database.
fn validate_removal(entries: &[StockEntryInput]) -> Result<(), AppError> {
    if entries.iter().any(|entry| entry.quantity <= 0.0) {
        return Err(AppError::BadRequest(
            "a removal quantity has to be greater than zero".to_string(),
        ));
    }

    Ok(())
}

/// Takes stock off a material without deleting it — wastage, samples, or a
/// correction. Guarded per location in the repository, so removing more than
/// a location holds is refused rather than driving it negative.
pub async fn remove_stock(
    state: &AppState,
    material_id: Uuid,
    input: AddStockInput,
    actor: &Actor,
) -> Result<Material, AppError> {
    let material = repository::get_material(state, material_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("material {material_id} not found")))?;

    validate_removal(&input.entries)?;

    let context = StockContext::new(Reason::Adjustment, actor).note(input.note.as_deref());
    let refused = repository::remove_stock(state, material_id, &input.entries, &context).await?;

    if let Some(branch_id) = refused.first() {
        let location = material
            .locations
            .iter()
            .find(|stock| stock.location_id == *branch_id)
            .map(|stock| stock.location.as_str())
            .unwrap_or("the selected location");
        return Err(AppError::BadRequest(format!(
            "not enough {} in stock at {location}",
            material.name,
        )));
    }

    let total_removed: f64 = input.entries.iter().map(|entry| entry.quantity).sum();
    tracing::info!(
        material_id = %material_id,
        locations = input.entries.len(),
        quantity_removed = total_removed,
        "material stock removed"
    );

    Ok(repository::get_material(state, material_id)
        .await?
        .expect("material was just confirmed to exist"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_receipt_cannot_take_stock_off() {
        let entry = |quantity| StockEntryInput {
            location_id: Uuid::nil(),
            quantity,
        };
        assert!(validate_receipt(&[entry(0.0), entry(12.5)]).is_ok());
        assert!(validate_receipt(&[entry(3.0), entry(-2.0)]).is_err());
        assert!(validate_receipt(&[entry(f64::NAN)]).is_err());
    }

    fn price_input(prices: [Option<f64>; 3]) -> PriceInput {
        PriceInput {
            junior_price: prices[0],
            normal_price: prices[1],
            large_price: prices[2],
        }
    }

    #[test]
    fn prices_are_all_or_nothing_and_validated() {
        assert_eq!(prices_from_input(&price_input([None; 3])).unwrap(), None);
        assert_eq!(
            prices_from_input(&price_input([Some(10.0), Some(20.0), Some(30.5)])).unwrap(),
            Some(MaterialPrices {
                junior_price: 10.0,
                normal_price: 20.0,
                large_price: 30.5,
            })
        );
        for partial in [
            [Some(1.0), None, None],
            [None, Some(1.0), Some(1.0)],
            [Some(-1.0), Some(1.0), Some(1.0)],
            [Some(1.001), Some(1.0), Some(1.0)],
        ] {
            assert!(
                prices_from_input(&price_input(partial)).is_err(),
                "{partial:?}"
            );
        }
    }

    #[sqlx::test]
    async fn only_a_colour_of_a_priced_family_may_leave_its_price_to_the_family(
        pool: sqlx::PgPool,
    ) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let family = |priced: bool| {
            let pool = pool.clone();
            async move {
                let price = priced.then_some(20.0);
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO material_families(name, junior_price, normal_price, large_price)
                     VALUES(gen_random_uuid()::text, $1, $1, $1) RETURNING id",
                )
                .bind(price)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let priced = family(true).await;
        let unpriced = family(false).await;
        let none = price_input([None; 3]);
        let own = price_input([Some(1.0); 3]);

        assert_eq!(
            colour_prices(&state, Some(priced), &none).await.unwrap(),
            None
        );
        for family_id in [None, Some(unpriced), Some(Uuid::new_v4())] {
            assert!(
                matches!(
                    colour_prices(&state, family_id, &none).await,
                    Err(AppError::BadRequest(_))
                ),
                "{family_id:?}"
            );
        }
        for family_id in [None, Some(unpriced)] {
            assert!(colour_prices(&state, family_id, &own)
                .await
                .unwrap()
                .is_some());
        }
    }

    #[sqlx::test]
    async fn a_sku_names_one_material_and_blank_skus_never_collide(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let create = |sku: Option<&str>| {
            let input: CreateMaterialInput = serde_json::from_value(serde_json::json!({
                "name": "Cotton",
                "sku": sku,
                "unit": "meters",
                "juniorPrice": 10,
                "normalPrice": 20,
                "largePrice": 30,
            }))
            .unwrap();
            create_material(&state, input, &Actor::NONE)
        };

        let first = create(Some(" JC-100 ")).await.unwrap();
        assert_eq!(first.sku.as_deref(), Some("JC-100"));
        assert!(matches!(
            create(Some("JC-100")).await,
            Err(AppError::Conflict(_))
        ));

        for blank in [None, Some(""), Some("   ")] {
            assert_eq!(create(blank).await.unwrap().sku, None, "{blank:?}");
        }
    }

    fn entries(quantities: &[f64]) -> Vec<StockEntryInput> {
        quantities
            .iter()
            .map(|quantity| StockEntryInput {
                location_id: Uuid::nil(),
                quantity: *quantity,
            })
            .collect()
    }

    #[test]
    fn validate_removal_rejects_a_non_positive_quantity() {
        assert!(validate_removal(&entries(&[0.5, 12.0])).is_ok());
        for quantity in [0.0, -1.0] {
            let error = validate_removal(&entries(&[3.0, quantity])).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{quantity}");
        }
    }
}

#[cfg(test)]
mod group_tests {
    use super::*;
    use crate::list::{parse, RawListParams};
    use serde_json::json;
    use sqlx::PgPool;

    fn params(value: serde_json::Value) -> ListParams {
        let raw: RawListParams = serde_json::from_value(value).unwrap();
        parse(raw).unwrap()
    }

    #[sqlx::test]
    async fn families_page_as_one_row_with_their_colours_nested(pool: PgPool) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let family: Uuid = sqlx::query_scalar(
            "INSERT INTO material_families(name,junior_price,normal_price,large_price) VALUES('Zabrjad',14,20,22) RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let store: Uuid =
            sqlx::query_scalar("INSERT INTO branch(name) VALUES('Store') RETURNING id")
                .fetch_one(&pool)
                .await
                .unwrap();
        let shop: Uuid = sqlx::query_scalar("INSERT INTO branch(name) VALUES('Shop') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        for (name, sku, family, own, stock) in [
            (
                "Zabrjad 1",
                "GS-1",
                Some(family),
                None,
                vec![(store, 4.0), (shop, 1.0)],
            ),
            (
                "Zabrjad 2",
                "GS-2",
                Some(family),
                Some(30.0),
                vec![(store, 6.5)],
            ),
            ("Linen", "LN", None, Some(9.0), vec![(shop, 2.0)]),
        ] {
            let id: Uuid = sqlx::query_scalar(
                "INSERT INTO materials(name,sku,family_id,junior_price,normal_price,large_price) VALUES($1,$2,$3,$4,$4,$4) RETURNING id",
            )
            .bind(name)
            .bind(sku)
            .bind(family)
            .bind(own)
            .fetch_one(&pool)
            .await
            .unwrap();
            for (branch, quantity) in stock {
                sqlx::query(
                    "INSERT INTO material_stock(material_id,branch_id,quantity) VALUES($1,$2,$3)",
                )
                .bind(id)
                .bind(branch)
                .bind(quantity)
                .execute(&pool)
                .await
                .unwrap();
            }
        }

        let page = list_groups(&state, &params(json!({ "perPage": 10 })))
            .await
            .unwrap();
        assert_eq!(page.total, 2, "one family row plus one ungrouped material");
        let linen = &page.data[0];
        assert_eq!(
            (linen.kind.as_str(), linen.name.as_str()),
            ("material", "Linen")
        );
        assert!(linen.colours.is_empty());
        let zabrjad = &page.data[1];
        assert_eq!(zabrjad.kind, "family");
        assert_eq!(zabrjad.family_id, Some(family));
        assert_eq!((zabrjad.colour_count, zabrjad.override_count), (2, 1));
        assert_eq!(zabrjad.normal_price, Some(20.0));
        assert_eq!(zabrjad.total_quantity, 11.5);
        let per_location: Vec<_> = zabrjad
            .locations
            .iter()
            .map(|l| (l.location.as_str(), l.quantity))
            .collect();
        assert_eq!(per_location, vec![("Shop", 1.0), ("Store", 10.5)]);
        let colours: Vec<_> = zabrjad
            .colours
            .iter()
            .map(|c| (c.name.as_str(), c.normal_price, c.price_overridden))
            .collect();
        assert_eq!(
            colours,
            vec![
                ("Zabrjad 1", Some(20.0), false),
                ("Zabrjad 2", Some(30.0), true)
            ]
        );

        // A colour's SKU finds its family; the search runs on the family row.
        let found = list_groups(
            &state,
            &params(json!({
                "perPage": 10,
                "filters": json!([
                    { "id": "name", "value": "gs-2", "variant": "text", "operator": "iLike" }
                ])
                .to_string(),
            })),
        )
        .await
        .unwrap();
        assert_eq!(found.total, 1);
        assert_eq!(found.data[0].name, "Zabrjad");
        assert_eq!(found.data[0].colours.len(), 2);
    }
}

#[cfg(test)]
mod transfer_tests {
    use super::*;
    #[test]
    fn transfer_requires_distinct_locations_and_a_positive_storable_quantity() {
        let from = Uuid::new_v4();
        let to = Uuid::new_v4();
        for quantity in [0.0, -1.0, 0.001, 1.001, f64::NAN, f64::INFINITY] {
            assert!(validate_transfer(&TransferStockInput {
                from_location_id: from,
                to_location_id: to,
                quantity,
                note: None,
            })
            .is_err());
        }
        assert!(validate_transfer(&TransferStockInput {
            from_location_id: from,
            to_location_id: from,
            quantity: 1.0,
            note: None,
        })
        .is_err());
        assert!(validate_transfer(&TransferStockInput {
            from_location_id: from,
            to_location_id: to,
            quantity: 0.01,
            note: None,
        })
        .is_ok());
    }
}
