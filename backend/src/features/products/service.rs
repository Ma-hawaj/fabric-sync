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
        AddStockInput, CreateProductInput, Product, ProductGroup, StockEntryInput,
        TransferStockInput, UpdateProductInput,
    },
};

fn normalized_name(name: &str) -> Result<String, AppError> {
    let name = name.trim();

    if name.is_empty() {
        return Err(AppError::BadRequest(
            "product name cannot be empty".to_string(),
        ));
    }

    Ok(name.to_string())
}

// On create a blank SKU means "none given", so it is stored as NULL — the
// column is UNIQUE and Postgres allows repeated NULLs but not repeated ''.
fn created_sku(sku: Option<&str>) -> Option<String> {
    sku.map(str::trim)
        .filter(|sku| !sku.is_empty())
        .map(str::to_string)
}

// On update the same blank means "clear the stored one", which the repository
// distinguishes from an omitted field by the empty string.
fn updated_sku(sku: Option<&str>) -> Option<String> {
    sku.map(|sku| sku.trim().to_string())
}

fn validate_unit_price(unit_price: f64) -> Result<(), AppError> {
    if unit_price < 0.0 {
        return Err(AppError::BadRequest(
            "a product price cannot be negative".to_string(),
        ));
    }

    Ok(())
}

fn validate_entries(entries: &[StockEntryInput]) -> Result<(), AppError> {
    if entries.iter().any(|entry| entry.quantity < 0.0) {
        return Err(AppError::BadRequest(
            "a stock quantity cannot be negative".to_string(),
        ));
    }

    Ok(())
}

pub async fn list_products(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<Product>, AppError> {
    repository::list_products(state, params).await
}

/// The grouped products table. Pages over families and ungrouped products
/// first, then loads the variants of just that page's families — the same
/// paginate-then-enrich shape as the inventory's `list_groups`.
pub async fn list_groups(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<ProductGroup>, AppError> {
    let mut page = repository::list_groups(state, params).await?;
    let family_ids: Vec<Uuid> = page.data.iter().filter_map(|row| row.family_id).collect();
    let mut variants = repository::variants_of(state, &family_ids).await?;
    for row in &mut page.data {
        if let Some(family_id) = row.family_id {
            let (mine, rest): (Vec<_>, Vec<_>) = variants
                .into_iter()
                .partition(|variant| variant.family_id == Some(family_id));
            row.variants = mine;
            variants = rest;
        }
    }
    Ok(page)
}

pub async fn get_product(state: &AppState, product_id: Uuid) -> Result<Product, AppError> {
    repository::get_product(state, product_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("product {product_id} not found")))
}

pub async fn create_product(
    state: &AppState,
    input: CreateProductInput,
    actor: &Actor,
) -> Result<Product, AppError> {
    let name = normalized_name(&input.name)?;
    let sku = created_sku(input.sku.as_deref());
    if let Some(unit_price) = input.unit_price {
        validate_unit_price(unit_price)?;
    }
    validate_entries(&input.entries)?;
    // An ungrouped product has nothing to follow, so no price means free, as
    // it always has.
    let unit_price = match input.family_id {
        Some(_) => input.unit_price,
        None => Some(input.unit_price.unwrap_or(0.0)),
    };

    let product_id = repository::create_product(
        state,
        &name,
        sku.as_deref(),
        input.family_id,
        unit_price,
        &input.entries,
        &StockContext::new(Reason::Receipt, actor).note(Some("Opening stock for a new product")),
    )
    .await?;

    tracing::info!(product_id = %product_id, name = %name, unit_price = ?unit_price, "product created");

    Ok(repository::get_product(state, product_id)
        .await?
        .expect("product was just created"))
}

/// The family and own price a product ends up with after `input`.
fn resolve_pricing(
    current: &repository::PricingState,
    input: &UpdateProductInput,
) -> Result<(Option<Uuid>, Option<f64>), AppError> {
    let reject = |message: &str| Err(AppError::BadRequest(message.into()));
    if input.remove_from_family && input.family_id.is_some() {
        return reject("either move the product to a family or take it out of one");
    }
    if input.follow_family_price && input.unit_price.is_some() {
        return reject("either give the product its own price or follow its family's");
    }
    let family_id = if input.remove_from_family {
        None
    } else {
        input.family_id.or(current.family_id)
    };
    let own_price = if input.follow_family_price {
        None
    } else {
        input.unit_price.or(current.own_price)
    };
    if family_id.is_none() && own_price.is_none() {
        return reject("a product outside a family needs its own price");
    }
    Ok((family_id, own_price))
}

pub async fn update_product(
    state: &AppState,
    product_id: Uuid,
    input: UpdateProductInput,
) -> Result<Product, AppError> {
    let name = input.name.as_deref().map(normalized_name).transpose()?;
    let sku = updated_sku(input.sku.as_deref());

    if let Some(unit_price) = input.unit_price {
        validate_unit_price(unit_price)?;
    }

    let mut tx = state.db().begin().await?;
    let current = repository::pricing_for_update(&mut tx, product_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("product {product_id} not found")))?;
    let (family_id, own_price) = resolve_pricing(&current, &input)?;
    repository::update_product(
        &mut tx,
        product_id,
        name.as_deref(),
        sku.as_deref(),
        family_id,
        own_price,
        input.is_active,
    )
    .await?;
    tx.commit().await?;

    tracing::info!(
        product_id = %product_id,
        is_active = ?input.is_active,
        unit_price = ?own_price,
        family_id = ?family_id,
        "product updated"
    );

    Ok(repository::get_product(state, product_id)
        .await?
        .expect("product was just updated"))
}

pub async fn add_stock(
    state: &AppState,
    product_id: Uuid,
    input: AddStockInput,
    actor: &Actor,
) -> Result<Product, AppError> {
    if repository::get_product(state, product_id).await?.is_none() {
        return Err(AppError::NotFound(format!(
            "product {product_id} not found"
        )));
    }

    validate_entries(&input.entries)?;

    let context = StockContext::new(Reason::Receipt, actor).note(input.note.as_deref());
    repository::add_stock(state, product_id, &input.entries, &context).await?;

    let total_added: f64 = input.entries.iter().map(|entry| entry.quantity).sum();
    tracing::info!(
        product_id = %product_id,
        locations = input.entries.len(),
        quantity_added = total_added,
        "product stock added"
    );

    Ok(repository::get_product(state, product_id)
        .await?
        .expect("product was just confirmed to exist"))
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
    product_id: Uuid,
    input: TransferStockInput,
    actor: &Actor,
) -> Result<Product, AppError> {
    validate_transfer(&input)?;
    use repository::TransferResult;
    match repository::transfer_stock(state.db(), product_id, &input, actor).await? {
        TransferResult::MissingProduct => {
            return Err(AppError::NotFound(format!(
                "product {product_id} not found"
            )))
        }
        TransferResult::InvalidDestination => {
            return Err(AppError::BadRequest(
                "pick an active destination that holds stock".into(),
            ))
        }
        TransferResult::InsufficientStock => {
            return Err(AppError::BadRequest(
                "not enough of this product at the source location".into(),
            ))
        }
        TransferResult::Transferred => {}
    }
    tracing::info!(product_id = %product_id, from = %input.from_location_id, to = %input.to_location_id, quantity = input.quantity, "product stock moved");
    get_product(state, product_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn normalized_name_trims_surrounding_whitespace() {
        assert_eq!(normalized_name("  Silk Scarf \n").unwrap(), "Silk Scarf");
    }

    #[test]
    fn normalized_name_rejects_blank_names() {
        for name in ["", "   ", "\t\n"] {
            let error = normalized_name(name).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{name:?}");
        }
    }

    #[test]
    fn a_blank_sku_is_stored_as_null_on_create() {
        assert_eq!(created_sku(Some("   ")), None);
        assert_eq!(created_sku(None), None);
        assert_eq!(created_sku(Some(" SC-1 ")), Some("SC-1".to_string()));
    }

    #[test]
    fn a_blank_sku_clears_the_stored_one_on_update() {
        assert_eq!(updated_sku(Some("   ")), Some(String::new()));
        assert_eq!(updated_sku(None), None);
        assert_eq!(updated_sku(Some(" SC-1 ")), Some("SC-1".to_string()));
    }

    #[test]
    fn validate_unit_price_rejects_a_negative_price() {
        assert!(validate_unit_price(0.0).is_ok());
        assert!(validate_unit_price(49.5).is_ok());
        let error = validate_unit_price(-1.0).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
    }

    fn update(value: serde_json::Value) -> UpdateProductInput {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_variant_may_follow_its_family_but_an_ungrouped_product_needs_a_price() {
        let family = Uuid::new_v4();
        let variant = repository::PricingState {
            family_id: Some(family),
            own_price: Some(12.0),
        };
        assert_eq!(
            resolve_pricing(
                &variant,
                &update(serde_json::json!({ "followFamilyPrice": true }))
            )
            .unwrap(),
            (Some(family), None)
        );
        // Leaving the family keeps the price it already carries.
        assert_eq!(
            resolve_pricing(
                &variant,
                &update(serde_json::json!({ "removeFromFamily": true }))
            )
            .unwrap(),
            (None, Some(12.0))
        );
        let following = repository::PricingState {
            family_id: Some(family),
            own_price: None,
        };
        assert!(resolve_pricing(
            &following,
            &update(serde_json::json!({ "removeFromFamily": true }))
        )
        .is_err());
        assert_eq!(
            resolve_pricing(
                &following,
                &update(serde_json::json!({ "removeFromFamily": true, "unitPrice": 9 }))
            )
            .unwrap(),
            (None, Some(9.0))
        );
        assert!(resolve_pricing(
            &variant,
            &update(serde_json::json!({ "followFamilyPrice": true, "unitPrice": 9 }))
        )
        .is_err());
    }

    #[test]
    fn validate_entries_rejects_a_negative_quantity() {
        assert!(validate_entries(&entries(&[0.0, 12.0])).is_ok());
        let error = validate_entries(&entries(&[3.0, -1.0])).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
    }

    #[test]
    fn transfer_requires_distinct_locations_and_a_positive_storable_quantity() {
        let from = Uuid::new_v4();
        let to = Uuid::new_v4();
        let transfer = |from_location_id, to_location_id, quantity| TransferStockInput {
            from_location_id,
            to_location_id,
            quantity,
            note: None,
        };
        for quantity in [0.0, -1.0, 0.001, 1.001, f64::NAN, f64::INFINITY] {
            assert!(validate_transfer(&transfer(from, to, quantity)).is_err());
        }
        assert!(validate_transfer(&transfer(from, from, 1.0)).is_err());
        assert!(validate_transfer(&transfer(from, to, 1.0)).is_ok());
        assert!(validate_transfer(&transfer(from, to, 0.01)).is_ok());
    }

    #[sqlx::test]
    async fn moving_a_size_moves_its_familys_stock_between_locations(pool: sqlx::PgPool) {
        let family: Uuid = sqlx::query_scalar(
            "INSERT INTO product_families(name,unit_price) VALUES('Shemagh',10) RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let mut branches = Vec::new();
        for name in ["Main Store", "Riffa"] {
            let id: Uuid = sqlx::query_scalar("INSERT INTO branch(name) VALUES($1) RETURNING id")
                .bind(name)
                .fetch_one(&pool)
                .await
                .unwrap();
            branches.push(id);
        }
        let (main, riffa) = (branches[0], branches[1]);
        let mut sizes = Vec::new();
        for (name, stock) in [("Shemagh S", 6.0), ("Shemagh M", 4.0)] {
            let id: Uuid = sqlx::query_scalar(
                "INSERT INTO products(name,family_id) VALUES($1,$2) RETURNING id",
            )
            .bind(name)
            .bind(family)
            .fetch_one(&pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO product_stock(product_id,branch_id,quantity) VALUES($1,$2,$3::float8)",
            )
            .bind(id)
            .bind(main)
            .bind(stock)
            .execute(&pool)
            .await
            .unwrap();
            sizes.push(id);
        }
        let state = crate::test_support::state(pool.clone(), None, None).await;

        let moved = transfer_stock(
            &state,
            sizes[1],
            TransferStockInput {
                from_location_id: main,
                to_location_id: riffa,
                quantity: 3.0,
                note: None,
            },
            &Actor::NONE,
        )
        .await
        .unwrap();
        assert_eq!(moved.family_id, Some(family));
        assert_eq!(product_stock_at(&moved.locations, main), 1.0);
        assert_eq!(product_stock_at(&moved.locations, riffa), 3.0);

        // The family row sums its sizes: the same 10 in all, now split.
        let page = list_groups(&state, &ListParams::default()).await.unwrap();
        let row = page
            .data
            .iter()
            .find(|row| row.family_id == Some(family))
            .expect("the family has a row");
        assert_eq!(row.total_quantity, 10.0);
        assert_eq!(product_stock_at(&row.locations, main), 7.0);
        assert_eq!(product_stock_at(&row.locations, riffa), 3.0);
        let medium = row
            .variants
            .iter()
            .find(|size| size.id == sizes[1])
            .unwrap();
        assert_eq!(product_stock_at(&medium.locations, riffa), 3.0);
    }

    fn product_stock_at(locations: &[super::super::types::ProductLocationStock], at: Uuid) -> f64 {
        locations
            .iter()
            .find(|stock| stock.location_id == at)
            .map_or(0.0, |stock| stock.quantity)
    }
}
