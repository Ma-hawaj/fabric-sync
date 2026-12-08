//! Selling a catalog package: its contents become ordinary orders and product
//! lines, each priced at its share of the package price, so stock, production,
//! totals and returns need no package-specific path.

use std::collections::{HashMap, HashSet};

use uuid::Uuid;

use crate::{error::AppError, features::packages::types::FabricPriceRange};

use super::{
    repository,
    types::{
        CreateInvoiceInput, CreateProductLineInput, InvoiceEditPackage, MaterialSource,
        SavedOrderPricing,
    },
};

/// A package header waiting for its invoice to exist.
pub struct SoldPackage {
    package_id: Uuid,
    name: String,
    price: f64,
    fabric_price: FabricPriceRange,
}

/// What one sold package has to contain.
struct Terms {
    name: String,
    price: f64,
    thobe_count: i64,
    products: Vec<(Uuid, f64)>,
    /// The share each product line was sold at, for a package kept from the
    /// invoice; `None` for one sold from the catalog now.
    product_shares: Option<Vec<f64>>,
    /// The invoice's own package row, for a package kept through an edit.
    original_package_id: Option<Uuid>,
    fabric_price: FabricPriceRange,
    /// Fabrics already on the invoice stay allowed through a repricing.
    kept_material_ids: Vec<Uuid>,
}

fn bad_request(message: impl Into<String>) -> AppError {
    AppError::BadRequest(message.into())
}

/// Splits `price` across lines in proportion to their list values, in whole
/// hundredths, with leftovers going to the largest remainders so the shares
/// always add up to the price. All-zero values split evenly.
fn allocate_package(price: f64, values: &[f64]) -> Vec<f64> {
    let cents = |value: f64| (value * 100.0).round() as i128;
    let price = cents(price);
    let mut weights: Vec<i128> = values.iter().map(|value| cents(*value)).collect();
    if weights.iter().all(|weight| *weight == 0) {
        weights.fill(1);
    }
    let total: i128 = weights.iter().sum();
    if total == 0 {
        return Vec::new();
    }
    let mut shares: Vec<i128> = weights.iter().map(|w| price * w / total).collect();
    let mut by_remainder: Vec<usize> = (0..weights.len()).collect();
    by_remainder.sort_by_key(|&i| std::cmp::Reverse(price * weights[i] % total));
    let leftover = price - shares.iter().sum::<i128>();
    for &i in by_remainder.iter().take(leftover as usize) {
        shares[i] += 1;
    }
    shares
        .into_iter()
        .map(|share| share as f64 / 100.0)
        .collect()
}

/// Splits `price` like [`allocate_package`], except that lines already sold
/// keep the share they were sold at (`Some`), so an edit or a later catalog
/// change cannot move money between them. Only what is left is split across
/// the new lines (`None`). Falls back to a fresh split if the kept shares
/// cannot fit the price.
fn allocate_keeping(price: f64, lines: &[(f64, Option<f64>)]) -> Vec<f64> {
    let cents = |value: f64| (value * 100.0).round() as i128;
    let kept: i128 = lines
        .iter()
        .filter_map(|(_, share)| *share)
        .map(cents)
        .sum();
    let remainder = cents(price) - kept;
    let fresh: Vec<f64> = lines
        .iter()
        .filter(|(_, share)| share.is_none())
        .map(|(value, _)| *value)
        .collect();
    let any_kept = fresh.len() < lines.len();
    let fits = remainder >= 0 && (remainder == 0 || !fresh.is_empty());
    if !any_kept || !fits {
        let values: Vec<f64> = lines.iter().map(|(value, _)| *value).collect();
        return allocate_package(price, &values);
    }
    let mut fresh_shares = allocate_package(remainder as f64 / 100.0, &fresh).into_iter();
    lines
        .iter()
        .map(|(_, share)| match share {
            Some(share) => cents(*share) as f64 / 100.0,
            None => fresh_shares.next().expect("one share per new line"),
        })
        .collect()
}

async fn catalog_terms(
    tx: &mut sqlx::PgTransaction<'_>,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, (Terms, bool)>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        r#"
        SELECT
            k.id,
            k.name,
            k.price::float8 AS "price!",
            k.thobe_count,
            k.is_active,
            ARRAY(SELECT product_id FROM package_products
                  WHERE package_id = k.id ORDER BY id) AS "product_ids!",
            ARRAY(SELECT quantity::float8 FROM package_products
                  WHERE package_id = k.id ORDER BY id) AS "quantities!: Vec<f64>",
            k.min_fabric_price::float8 AS min_fabric_price,
            k.max_fabric_price::float8 AS max_fabric_price
        FROM packages k
        WHERE k.id = ANY($1)
        "#,
        ids,
    )
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let terms = Terms {
                name: row.name,
                price: row.price,
                thobe_count: row.thobe_count.into(),
                products: row.product_ids.into_iter().zip(row.quantities).collect(),
                product_shares: None,
                original_package_id: None,
                fabric_price: FabricPriceRange {
                    min: row.min_fabric_price,
                    max: row.max_fabric_price,
                },
                kept_material_ids: Vec::new(),
            };
            (row.id, (terms, row.is_active))
        })
        .collect())
}

/// Checks each package against its terms, appends its product lines to
/// `input.products` and overwrites the packaged prices with their shares. Runs
/// after the orders are priced from the catalog and before totals are checked.
pub async fn resolve_packages(
    tx: &mut sqlx::PgTransaction<'_>,
    input: &mut CreateInvoiceInput,
    saved: &[InvoiceEditPackage],
    saved_orders: &HashMap<Uuid, SavedOrderPricing>,
) -> Result<Vec<SoldPackage>, AppError> {
    let mut keys = HashMap::new();
    let mut kept = HashSet::new();
    for (index, line) in input.packages.iter().enumerate() {
        if line.key.trim().is_empty() || keys.insert(line.key.clone(), index).is_some() {
            return Err(bad_request("each package needs its own key"));
        }
        if let Some(original) = line.original_package_id {
            let matches = saved
                .iter()
                .any(|s| s.original_package_id == original && s.package_id == line.package_id);
            if !matches || !kept.insert(original) {
                return Err(bad_request(
                    "original package must belong to this invoice and occur only once",
                ));
            }
        }
    }
    for order in input.customers.iter_mut().flat_map(|c| &mut c.orders) {
        order.package_index = match &order.package_key {
            Some(key) => Some(
                *keys
                    .get(key)
                    .ok_or_else(|| bad_request("an order names a package that is not on sale"))?,
            ),
            None => None,
        };
    }

    let new_ids: Vec<Uuid> = input
        .packages
        .iter()
        .filter(|line| line.original_package_id.is_none())
        .map(|line| line.package_id)
        .collect();
    let catalog = catalog_terms(tx, &new_ids).await?;
    let mut terms = Vec::with_capacity(input.packages.len());
    for line in &input.packages {
        terms.push(match line.original_package_id {
            // Kept from the invoice itself, so later catalog edits or a
            // retirement do not change what was already sold.
            Some(original) => {
                let old = saved
                    .iter()
                    .find(|s| s.original_package_id == original)
                    .expect("checked above");
                Terms {
                    name: old.name.clone(),
                    price: old.price,
                    thobe_count: old.thobe_count,
                    products: old
                        .products
                        .iter()
                        .map(|p| (p.product_id, p.quantity))
                        .collect(),
                    product_shares: Some(old.products.iter().map(|p| p.share_total).collect()),
                    original_package_id: Some(original),
                    fabric_price: FabricPriceRange {
                        min: old.min_fabric_price,
                        max: old.max_fabric_price,
                    },
                    kept_material_ids: old.kept_material_ids.clone(),
                }
            }
            None => {
                let (found, is_active) = catalog.get(&line.package_id).ok_or_else(|| {
                    bad_request(format!("no package with id {}", line.package_id))
                })?;
                if !is_active {
                    return Err(bad_request(format!("{} is no longer sold", found.name)));
                }
                Terms {
                    name: found.name.clone(),
                    price: found.price,
                    thobe_count: found.thobe_count,
                    products: found.products.clone(),
                    product_shares: None,
                    original_package_id: None,
                    fabric_price: found.fabric_price,
                    kept_material_ids: Vec::new(),
                }
            }
        });
    }

    let product_ids: Vec<Uuid> = terms
        .iter()
        .flat_map(|t| t.products.iter().map(|(id, _)| *id))
        .collect();
    let list_prices: HashMap<Uuid, f64> = if product_ids.is_empty() {
        HashMap::new()
    } else {
        sqlx::query!(
            r#"SELECT id, unit_price::float8 AS "unit_price!" FROM products WHERE id = ANY($1)"#,
            &product_ids,
        )
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .map(|row| (row.id, row.unit_price))
        .collect()
    };

    let material_ids: Vec<Uuid> = input
        .customers
        .iter()
        .flat_map(|c| &c.orders)
        .filter(|order| order.package_index.is_some())
        .filter_map(|order| order.material_id)
        .collect();
    let fabric_prices: HashMap<Uuid, Option<f64>> = if material_ids.is_empty() {
        HashMap::new()
    } else {
        sqlx::query!(
            r#"SELECT id, normal_price::float8 AS normal_price FROM materials WHERE id = ANY($1)"#,
            &material_ids,
        )
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .map(|row| (row.id, row.normal_price))
        .collect()
    };

    let mut sold = Vec::with_capacity(terms.len());
    for (index, (line, terms)) in input.packages.iter().zip(terms).enumerate() {
        let mut values = Vec::new();
        for order in input.customers.iter().flat_map(|c| &c.orders) {
            if order.package_index != Some(index) {
                continue;
            }
            let allowed = order.material_source == MaterialSource::Shop
                && order.material_id.is_some_and(|id| {
                    terms.kept_material_ids.contains(&id)
                        || terms
                            .fabric_price
                            .allows(fabric_prices.get(&id).copied().flatten())
                });
            if !allowed {
                return Err(bad_request(format!(
                    "choose a shop fabric within {}'s price range",
                    terms.name
                )));
            }
            // A thobe kept in the same package keeps the share it was sold at.
            let kept_share = order
                .original_order_id
                .and_then(|id| saved_orders.get(&id))
                .filter(|old| {
                    terms.original_package_id.is_some()
                        && old.invoice_package_id == terms.original_package_id
                })
                .map(|old| old.price);
            values.push((order.price, kept_share));
        }
        let thobes = values.len();
        if thobes as i64 != terms.thobe_count {
            return Err(bad_request(format!(
                "{} needs exactly {} thobe(s); {thobes} added",
                terms.name, terms.thobe_count
            )));
        }
        for (position, (product_id, quantity)) in terms.products.iter().enumerate() {
            let value = list_prices.get(product_id).copied().unwrap_or(0.0) * quantity;
            let kept_share = terms
                .product_shares
                .as_ref()
                .and_then(|shares| shares.get(position).copied());
            values.push((value, kept_share));
        }

        let mut shares = allocate_keeping(terms.price, &values).into_iter();
        for order in input.customers.iter_mut().flat_map(|c| &mut c.orders) {
            if order.package_index == Some(index) {
                order.price = shares.next().expect("one share per line");
            }
        }
        for (product_id, quantity) in terms.products {
            let share = shares.next().expect("one share per line");
            let branch_id = line.branch_id.ok_or_else(|| {
                bad_request(format!("pick where {}'s products come from", terms.name))
            })?;
            input.products.push(CreateProductLineInput {
                original_item_id: None,
                product_id,
                quantity,
                unit_price: (share / quantity * 100.0).round() / 100.0,
                branch_id,
                package_index: Some(index),
                share_total: Some(share),
            });
        }
        sold.push(SoldPackage {
            package_id: line.package_id,
            name: terms.name,
            price: terms.price,
            fabric_price: terms.fabric_price,
        });
    }
    Ok(sold)
}

/// Writes the headers, returning their ids in `input.packages` order.
pub async fn insert_packages(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    sold: &[SoldPackage],
) -> Result<Vec<Uuid>, sqlx::Error> {
    let mut ids = Vec::with_capacity(sold.len());
    for package in sold {
        ids.push(
            repository::insert_invoice_package(
                tx,
                invoice_id,
                package.package_id,
                &package.name,
                package.price,
                package.fabric_price,
            )
            .await?,
        );
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::allocate_package;

    fn cents(values: &[f64]) -> i64 {
        values.iter().map(|v| (v * 100.0).round() as i64).sum()
    }

    #[test]
    fn splits_in_proportion_to_list_values() {
        assert_eq!(allocate_package(30.0, &[40.0, 20.0]), vec![20.0, 10.0]);
    }

    #[test]
    fn leftover_hundredths_keep_the_sum_exact() {
        let shares = allocate_package(100.0, &[1.0, 1.0, 1.0]);
        assert_eq!(shares, vec![33.34, 33.33, 33.33]);
        let shares = allocate_package(29.99, &[45.0, 120.0, 17.35]);
        assert_eq!(cents(&shares), 2999);
    }

    #[test]
    fn kept_lines_keep_their_shares() {
        use super::allocate_keeping;
        // A repriced thobe (now 90) moves nothing between the kept lines.
        let lines = [(90.0, Some(20.0)), (10.0, Some(5.0)), (20.0, Some(10.0))];
        assert_eq!(allocate_keeping(35.0, &lines), vec![20.0, 5.0, 10.0]);
        // A replaced thobe takes what the kept lines leave.
        let lines = [(90.0, None), (10.0, Some(5.0)), (20.0, Some(10.0))];
        assert_eq!(allocate_keeping(35.0, &lines), vec![20.0, 5.0, 10.0]);
        // Nothing kept is an ordinary split.
        let lines = [(40.0, None), (10.0, None), (20.0, None)];
        assert_eq!(allocate_keeping(35.0, &lines), vec![20.0, 5.0, 10.0]);
    }

    #[test]
    fn kept_shares_that_cannot_fit_split_afresh() {
        use super::allocate_keeping;
        let lines = [(40.0, Some(30.0)), (10.0, Some(30.0))];
        assert_eq!(allocate_keeping(35.0, &lines), vec![28.0, 7.0]);
        let lines = [(40.0, Some(20.0)), (10.0, Some(5.0))];
        assert_eq!(allocate_keeping(35.0, &lines), vec![28.0, 7.0]);
    }

    #[test]
    fn all_zero_values_split_evenly() {
        assert_eq!(allocate_package(10.0, &[0.0, 0.0]), vec![5.0, 5.0]);
    }

    #[test]
    fn a_free_line_takes_nothing_from_priced_ones() {
        assert_eq!(allocate_package(10.0, &[0.0, 5.0]), vec![0.0, 10.0]);
    }
}
