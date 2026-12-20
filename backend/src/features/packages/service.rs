use std::collections::HashSet;

use uuid::Uuid;

use crate::{
    error::AppError,
    features::pricing::service::validate_amount,
    list::{self, ListParams},
    state::AppState,
};

use super::{
    repository,
    types::{
        CreatePackageInput, FabricPriceRange, Package, PackageProductInput, UpdatePackageInput,
    },
};

const MAX_THOBES: i32 = 20;

fn normalized_name(name: &str) -> Result<String, AppError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("package name cannot be empty".into()));
    }
    Ok(name.to_string())
}

fn validate_contents(
    price: f64,
    thobe_count: i32,
    products: &[PackageProductInput],
    fabric_price: FabricPriceRange,
) -> Result<(), AppError> {
    let reject = |message: &str| Err(AppError::BadRequest(message.into()));

    validate_amount(price)?;
    if !(0..=MAX_THOBES).contains(&thobe_count) {
        return reject("a package holds between 0 and 20 thobes");
    }
    if thobe_count == 0 && products.is_empty() {
        return reject("a package needs at least one product or thobe");
    }
    for bound in [fabric_price.min, fabric_price.max].into_iter().flatten() {
        validate_amount(bound)?;
    }
    if fabric_price
        .min
        .zip(fabric_price.max)
        .is_some_and(|(min, max)| min > max)
    {
        return reject("the lowest fabric price cannot be above the highest");
    }

    let mut seen = HashSet::new();
    for line in products {
        if line.quantity < 0.01 || validate_amount(line.quantity).is_err() {
            return reject("a package product needs a quantity greater than zero");
        }
        let item = match (line.product_id, line.family_id) {
            (Some(product_id), None) => product_id,
            // A variant is picked per piece when the package is sold.
            (None, Some(_)) if line.quantity.fract() != 0.0 => {
                return reject("an \"any size\" item needs a whole number of pieces");
            }
            (None, Some(family_id)) => family_id,
            _ => return reject("a package item names either a product or a product family"),
        };
        if !seen.insert(item) {
            return reject("list each product once and raise its quantity instead");
        }
    }
    Ok(())
}

pub async fn list_packages(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<Package>, AppError> {
    repository::list_packages(state, params).await
}

pub async fn get_package(state: &AppState, package_id: Uuid) -> Result<Package, AppError> {
    repository::get_package(state, package_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("package {package_id} not found")))
}

pub async fn create_package(
    state: &AppState,
    input: CreatePackageInput,
) -> Result<Package, AppError> {
    let name = normalized_name(&input.name)?;
    // A fabric range only means something when there is a thobe to cut.
    let fabric_price = if input.thobe_count > 0 {
        input.fabric_price
    } else {
        FabricPriceRange::default()
    };
    validate_contents(
        input.price,
        input.thobe_count,
        &input.products,
        fabric_price,
    )?;

    let mut tx = state.db().begin().await?;
    let package_id =
        repository::insert_package(&mut tx, &name, input.price, input.thobe_count, fabric_price)
            .await?;
    repository::replace_products(&mut tx, package_id, &input.products).await?;
    tx.commit().await?;

    tracing::info!(package_id = %package_id, name = %name, price = input.price, "package created");
    get_package(state, package_id).await
}

pub async fn update_package(
    state: &AppState,
    package_id: Uuid,
    input: UpdatePackageInput,
) -> Result<Package, AppError> {
    // Read under the row lock, inside the transaction that writes: omitted
    // fields are filled from the latest committed values, never a stale read.
    let mut tx = state.db().begin().await?;
    let current = repository::get_package_for_update(&mut tx, package_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("package {package_id} not found")))?;
    let name = match input.name.as_deref() {
        Some(name) => normalized_name(name)?,
        None => current.name,
    };
    let price = input.price.unwrap_or(current.price);
    let thobe_count = input.thobe_count.unwrap_or(current.thobe_count);
    let products = input.products.unwrap_or_else(|| {
        current
            .products
            .iter()
            .map(|line| PackageProductInput {
                product_id: line.product_id,
                family_id: line.family_id,
                quantity: line.quantity,
            })
            .collect()
    });
    let fabric_price = if thobe_count > 0 {
        input.fabric_price.unwrap_or(FabricPriceRange {
            min: current.min_fabric_price,
            max: current.max_fabric_price,
        })
    } else {
        FabricPriceRange::default()
    };
    validate_contents(price, thobe_count, &products, fabric_price)?;

    repository::update_package(
        &mut tx,
        package_id,
        &name,
        price,
        thobe_count,
        input.is_active.unwrap_or(current.is_active),
        fabric_price,
    )
    .await?;
    repository::replace_products(&mut tx, package_id, &products).await?;
    tx.commit().await?;

    tracing::info!(package_id = %package_id, price, "package updated");
    get_package(state, package_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn product(id: u128, quantity: f64) -> PackageProductInput {
        PackageProductInput {
            product_id: Some(Uuid::from_u128(id)),
            family_id: None,
            quantity,
        }
    }

    fn family(id: u128, quantity: f64) -> PackageProductInput {
        PackageProductInput {
            product_id: None,
            family_id: Some(Uuid::from_u128(id)),
            quantity,
        }
    }

    fn range(min: Option<f64>, max: Option<f64>) -> FabricPriceRange {
        FabricPriceRange { min, max }
    }

    #[test]
    fn accepts_products_with_a_thobe() {
        let any = FabricPriceRange::default();
        assert!(validate_contents(30.0, 1, &[product(1, 2.0)], any).is_ok());
        assert!(validate_contents(30.0, 0, &[product(1, 1.0), family(2, 2.0)], any).is_ok());
    }

    #[test]
    fn a_fabric_range_is_inclusive_and_may_be_open_ended() {
        let between = range(Some(20.0), Some(40.0));
        assert!(between.allows(Some(20.0)) && between.allows(Some(40.0)));
        assert!(!between.allows(Some(19.99)) && !between.allows(Some(40.01)));
        assert!(!between.allows(None));
        assert!(range(None, Some(40.0)).allows(Some(1.0)));
        assert!(range(Some(20.0), None).allows(Some(900.0)));
        assert!(range(None, None).allows(None));
    }

    #[sqlx::test]
    async fn the_catalog_round_trips_and_keeps_contents_on_a_partial_update(db: sqlx::PgPool) {
        let product_id: Uuid = sqlx::query_scalar(
            "INSERT INTO products(name,unit_price) VALUES('Cap',4) RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let state = crate::test_support::state(db, None, None).await;
        let input = serde_json::from_value(serde_json::json!({
            "name": " Caps ", "price": 6, "products": [{ "productId": product_id, "quantity": 2 }]
        }))
        .unwrap();
        let created = create_package(&state, input).await.unwrap();
        assert_eq!(created.name, "Caps");

        let retired = UpdatePackageInput {
            is_active: Some(false),
            ..Default::default()
        };
        update_package(&state, created.id, retired).await.unwrap();

        let params = ListParams::default();
        let page = list_packages(&state, &params).await.unwrap();
        assert!(!page.data[0].is_active);
        assert_eq!(page.data[0].products[0].quantity, 2.0);
        assert_eq!(page.data[0].products[0].unit_price, 4.0);
    }

    #[test]
    fn rejects_unusable_contents() {
        let any = FabricPriceRange::default();
        for result in [
            validate_contents(30.0, 0, &[], any),
            validate_contents(-1.0, 1, &[], any),
            validate_contents(30.0, -1, &[product(1, 1.0)], any),
            validate_contents(30.0, 0, &[product(1, 0.0)], any),
            validate_contents(30.0, 0, &[product(1, 1.0), product(1, 1.0)], any),
            validate_contents(30.0, 0, &[family(1, 1.0), family(1, 1.0)], any),
            validate_contents(
                30.0,
                0,
                &[PackageProductInput {
                    product_id: Some(Uuid::from_u128(1)),
                    family_id: Some(Uuid::from_u128(2)),
                    quantity: 1.0,
                }],
                any,
            ),
            validate_contents(
                30.0,
                0,
                &[PackageProductInput {
                    product_id: None,
                    family_id: None,
                    quantity: 1.0,
                }],
                any,
            ),
            validate_contents(30.0, 1, &[], range(Some(-1.0), None)),
            validate_contents(30.0, 1, &[], range(Some(40.0), Some(20.0))),
        ] {
            assert!(matches!(result, Err(AppError::BadRequest(_))));
        }
    }
}
