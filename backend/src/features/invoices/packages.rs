//! Selling a catalog package: its contents become ordinary orders and product
//! lines, each priced at its share of the package price, so stock, production,
//! totals and returns need no package-specific path.

use std::collections::{HashMap, HashSet};

use uuid::Uuid;

use crate::{
    error::AppError,
    features::{materials, packages::types::FabricPriceRange, products},
};

use super::{
    repository,
    types::{
        CreateInvoiceInput, CreatePackageLineInput, CreateProductLineInput, InvoiceEditPackage,
        MaterialSource, PackageChoiceInput, SavedOrderPricing,
    },
};

/// A package header waiting for its invoice to exist.
pub struct SoldPackage {
    package_id: Uuid,
    name: String,
    price: f64,
    fabric_price: FabricPriceRange,
    /// The options of its choices between products, saved with the sale.
    choices: Vec<(Uuid, PickOptions)>,
}

/// What one sold package has to contain.
#[derive(Clone)]
struct Terms {
    name: String,
    price: f64,
    thobe_count: i64,
    items: Vec<TermItem>,
    /// The invoice's own package row, for a package kept through an edit.
    original_package_id: Option<Uuid>,
    fabric_price: FabricPriceRange,
    /// Fabrics already on the invoice stay allowed through a repricing.
    kept_material_ids: Vec<Uuid>,
}

/// What an item's pieces may be picked from: these products, and any variant
/// of these families.
#[derive(Clone, Default)]
struct PickOptions {
    product_ids: Vec<Uuid>,
    family_ids: Vec<Uuid>,
}

impl PickOptions {
    fn allows(&self, product_id: Uuid, product: &ChoiceProduct) -> bool {
        product.is_active
            && (self.product_ids.contains(&product_id)
                || product
                    .family_id
                    .is_some_and(|family_id| self.family_ids.contains(&family_id)))
    }
}

/// How a sale names the item it picks products for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum PickKey {
    /// An "any variant of" item, by its family.
    Family(Uuid),
    /// A choice between products, by its own id.
    Choice(Uuid),
}

impl PickKey {
    fn of(choice: &PackageChoiceInput) -> Option<Self> {
        match (choice.family_id, choice.choice_id) {
            (Some(id), None) => Some(Self::Family(id)),
            (None, Some(id)) => Some(Self::Choice(id)),
            _ => None,
        }
    }
}

/// One item of a package: an exact product, or a number of pieces picked at
/// the sale from a family's variants or a choice's options.
#[derive(Clone)]
enum TermItem {
    Product {
        product_id: Uuid,
        quantity: f64,
        /// The share it was sold at and where it came off, for a package kept
        /// from the invoice.
        kept_share: Option<f64>,
        kept_branch: Option<Uuid>,
    },
    Pick {
        key: PickKey,
        name: String,
        options: PickOptions,
        quantity: f64,
        /// The variants it was sold as, with their shares, for a package
        /// kept from the invoice; empty for one sold from the catalog now.
        kept: Vec<KeptVariant>,
    },
}

#[derive(Clone, Copy)]
struct KeptVariant {
    product_id: Uuid,
    quantity: f64,
    share: f64,
    branch_id: Option<Uuid>,
}

/// A product line a package expands into, before it is priced.
struct Expanded {
    product_id: Uuid,
    quantity: f64,
    branch_id: Uuid,
    /// The item it was picked for, unless the package names it exactly.
    picked_for: Option<PickKey>,
    kept_share: Option<f64>,
}

/// Quantities are NUMERIC(10, 2), so two hundredths apart is a difference.
fn same_quantity(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.005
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
            k.min_fabric_price::float8 AS min_fabric_price,
            k.max_fabric_price::float8 AS max_fabric_price
        FROM packages k
        WHERE k.id = ANY($1)
        -- Waits for a package edit in flight, so the header and the contents
        -- read below come from the same committed version.
        FOR SHARE
        "#,
        ids,
    )
    .fetch_all(&mut **tx)
    .await?;
    let items = sqlx::query!(
        r#"
        SELECT
            kp.package_id,
            kp.product_id,
            kp.family_id,
            COALESCE(f.name, choice.name) AS pick_name,
            choice.product_ids AS "product_ids!: Vec<Uuid>",
            choice.family_ids AS "family_ids!: Vec<Uuid>",
            kp.id,
            kp.quantity::float8 AS "quantity!"
        FROM package_products kp
        LEFT JOIN product_families f ON f.id = kp.family_id
        CROSS JOIN LATERAL (
            SELECT
                string_agg(
                    COALESCE(op.name, ofam.name || ' (any size)'), ' or ' ORDER BY o.id
                ) AS name,
                COALESCE(
                    array_agg(o.product_id ORDER BY o.id)
                        FILTER (WHERE o.product_id IS NOT NULL), '{}'
                ) AS product_ids,
                COALESCE(
                    array_agg(o.family_id ORDER BY o.id)
                        FILTER (WHERE o.family_id IS NOT NULL), '{}'
                ) AS family_ids
            FROM package_product_options o
            LEFT JOIN products op ON op.id = o.product_id
            LEFT JOIN product_families ofam ON ofam.id = o.family_id
            WHERE o.package_product_id = kp.id
        ) choice
        WHERE kp.package_id = ANY($1)
        ORDER BY kp.id
        "#,
        ids,
    )
    .fetch_all(&mut **tx)
    .await?;
    let mut by_package: HashMap<Uuid, Vec<TermItem>> = HashMap::new();
    for item in items {
        let term = match (item.product_id, item.family_id) {
            (Some(product_id), _) => TermItem::Product {
                product_id,
                quantity: item.quantity,
                kept_share: None,
                kept_branch: None,
            },
            (None, family_id) => TermItem::Pick {
                key: family_id.map_or(PickKey::Choice(item.id), PickKey::Family),
                name: item.pick_name.unwrap_or_default(),
                options: match family_id {
                    Some(id) => PickOptions {
                        product_ids: Vec::new(),
                        family_ids: vec![id],
                    },
                    None => PickOptions {
                        product_ids: item.product_ids,
                        family_ids: item.family_ids,
                    },
                },
                quantity: item.quantity,
                kept: Vec::new(),
            },
        };
        by_package.entry(item.package_id).or_default().push(term);
    }
    Ok(rows
        .into_iter()
        .map(|row| {
            let terms = Terms {
                name: row.name,
                price: row.price,
                thobe_count: row.thobe_count.into(),
                items: by_package.remove(&row.id).unwrap_or_default(),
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

/// The package as it was sold: exact lines keep their shares, and the lines
/// picked for an item are gathered back into that item.
fn kept_terms(old: &InvoiceEditPackage) -> Terms {
    let mut items: Vec<TermItem> = Vec::new();
    for line in &old.products {
        let picked_for = line
            .choice_id
            .map(PickKey::Choice)
            .or(line.family_id.map(PickKey::Family));
        let Some(picked_for) = picked_for else {
            items.push(TermItem::Product {
                product_id: line.product_id,
                quantity: line.quantity,
                kept_share: Some(line.share_total),
                kept_branch: line.branch_id,
            });
            continue;
        };
        let variant = KeptVariant {
            product_id: line.product_id,
            quantity: line.quantity,
            share: line.share_total,
            branch_id: line.branch_id,
        };
        let existing = items.iter_mut().find_map(|item| match item {
            TermItem::Pick {
                key,
                quantity,
                kept,
                ..
            } if *key == picked_for => Some((quantity, kept)),
            _ => None,
        });
        if let Some((quantity, variants)) = existing {
            *quantity += line.quantity;
            variants.push(variant);
            continue;
        }
        let (name, options) = match picked_for {
            PickKey::Family(id) => (
                old.families
                    .iter()
                    .find(|family| family.family_id == id)
                    .map(|family| family.name.clone()),
                PickOptions {
                    product_ids: Vec::new(),
                    family_ids: vec![id],
                },
            ),
            PickKey::Choice(id) => old
                .choices
                .iter()
                .find(|choice| choice.choice_id == id)
                .map(|choice| {
                    let options = PickOptions {
                        product_ids: choice.product_ids.clone(),
                        family_ids: choice.family_ids.clone(),
                    };
                    (Some(choice.name.clone()), options)
                })
                .unwrap_or_default(),
        };
        items.push(TermItem::Pick {
            key: picked_for,
            name: name.unwrap_or_else(|| line.name.clone()),
            options,
            quantity: line.quantity,
            kept: vec![variant],
        });
    }
    Terms {
        name: old.name.clone(),
        price: old.price,
        thobe_count: old.thobe_count,
        items,
        original_package_id: Some(old.original_package_id),
        fabric_price: FabricPriceRange {
            min: old.min_fabric_price,
            max: old.max_fabric_price,
        },
        kept_material_ids: old.kept_material_ids.clone(),
    }
}

/// A product a variant choice names, as the catalog holds it now.
struct ChoiceProduct {
    family_id: Option<Uuid>,
    is_active: bool,
}

/// The share each chosen line keeps from the lines the item was sold as. A
/// variant kept at the same quantity keeps its share wherever it now comes
/// from. One whose pieces were only regrouped between locations splits the
/// money it already held, so moving stock never moves money between products.
fn kept_shares(chosen: &[(Uuid, Uuid, f64)], kept: &[KeptVariant]) -> Vec<Option<f64>> {
    let mut shares = vec![None; chosen.len()];
    let mut left: Vec<&KeptVariant> = kept.iter().collect();
    // Lines that didn't move claim their share before those that did.
    for same_place in [true, false] {
        for (share, (product_id, branch_id, quantity)) in shares.iter_mut().zip(chosen) {
            if share.is_some() {
                continue;
            }
            let found = left.iter().position(|old| {
                old.product_id == *product_id
                    && same_quantity(old.quantity, *quantity)
                    && (!same_place || old.branch_id == Some(*branch_id))
            });
            if let Some(found) = found {
                *share = Some(left.remove(found).share);
            }
        }
    }
    let products: HashSet<Uuid> = left.iter().map(|old| old.product_id).collect();
    for product in products {
        let old = left.iter().filter(|old| old.product_id == product);
        let (held, money) = old.fold((0.0, 0.0), |(held, money), old| {
            (held + old.quantity, money + old.share)
        });
        let moved: Vec<usize> = (0..chosen.len())
            .filter(|&i| shares[i].is_none() && chosen[i].0 == product)
            .collect();
        let quantities: Vec<f64> = moved.iter().map(|&i| chosen[i].2).collect();
        if same_quantity(quantities.iter().sum(), held) {
            for (i, share) in moved.into_iter().zip(allocate_package(money, &quantities)) {
                shares[i] = Some(share);
            }
        }
    }
    shares
}

/// Turns a package's items into product lines, taking the picked items from the
/// sale's choices. A kept package with no choice for an item keeps what it was
/// sold as. Every line comes off the location named for it, else the package's,
/// else the one it was sold from.
fn expand(
    terms: &Terms,
    line: &CreatePackageLineInput,
    catalog: &HashMap<Uuid, ChoiceProduct>,
) -> Result<Vec<Expanded>, AppError> {
    for choice in &line.choices {
        let picked_for = PickKey::of(choice)
            .ok_or_else(|| bad_request("a choice names either a family or a package choice"))?;
        let known = terms
            .items
            .iter()
            .any(|item| matches!(item, TermItem::Pick { key, .. } if *key == picked_for));
        if !known {
            return Err(bad_request(format!(
                "{}'s contents have changed; remove it and add it again",
                terms.name
            )));
        }
        // Variants are chosen by the piece, like the package editor allows:
        // a fraction could not be stored exactly (or be restored on edit).
        if choice.quantity < 1.0 || choice.quantity.fract() != 0.0 {
            return Err(bad_request("choose a whole number of each product"));
        }
    }

    for source in &line.products {
        let known = terms.items.iter().any(
            |item| matches!(item, TermItem::Product { product_id, .. } if *product_id == source.product_id),
        );
        if !known {
            return Err(bad_request(format!(
                "{} does not include one of the products sent for it",
                terms.name
            )));
        }
    }
    let located = |named: Option<Uuid>, kept: Option<Uuid>| {
        named
            .or(line.branch_id)
            .or(kept)
            .ok_or_else(|| bad_request(format!("pick where {}'s products come from", terms.name)))
    };

    let mut lines = Vec::new();
    for item in &terms.items {
        match item {
            TermItem::Product {
                product_id,
                quantity,
                kept_share,
                kept_branch,
            } => lines.push(Expanded {
                product_id: *product_id,
                quantity: *quantity,
                branch_id: located(
                    line.products
                        .iter()
                        .find(|source| source.product_id == *product_id)
                        .map(|source| source.branch_id),
                    *kept_branch,
                )?,
                picked_for: None,
                kept_share: *kept_share,
            }),
            TermItem::Pick {
                key,
                name,
                options,
                quantity,
                kept,
            } => {
                let chosen: Vec<_> = line
                    .choices
                    .iter()
                    .filter(|choice| PickKey::of(choice) == Some(*key))
                    .collect();
                if chosen.is_empty() {
                    if kept.is_empty() {
                        return Err(bad_request(format!(
                            "choose which {name} goes in {}",
                            terms.name
                        )));
                    }
                    for old in kept {
                        lines.push(Expanded {
                            product_id: old.product_id,
                            quantity: old.quantity,
                            branch_id: located(None, old.branch_id)?,
                            picked_for: Some(*key),
                            kept_share: Some(old.share),
                        });
                    }
                    continue;
                }
                let total: f64 = chosen.iter().map(|choice| choice.quantity).sum();
                if !same_quantity(total, *quantity) {
                    return Err(bad_request(format!(
                        "{} needs {quantity} {name}; {total} chosen",
                        terms.name
                    )));
                }
                // The same variant chosen twice from one location is one line.
                let mut merged: Vec<(Uuid, Uuid, f64)> = Vec::new();
                for choice in chosen {
                    let branch_id = located(choice.branch_id, None)?;
                    match merged
                        .iter_mut()
                        .find(|(id, from, _)| *id == choice.product_id && *from == branch_id)
                    {
                        Some((_, _, quantity)) => *quantity += choice.quantity,
                        None => merged.push((choice.product_id, branch_id, choice.quantity)),
                    }
                }
                // Kept shares mean swapping one size leaves the others' money
                // where it was.
                let shares = kept_shares(&merged, kept);
                for ((product_id, branch_id, chosen_quantity), kept_share) in
                    merged.into_iter().zip(shares)
                {
                    // A variant this sale already holds stays choosable even
                    // if it has since been retired or moved to another family;
                    // a replacement must be active and among the options.
                    let allowed = kept.iter().any(|old| old.product_id == product_id)
                        || catalog
                            .get(&product_id)
                            .is_some_and(|product| options.allows(product_id, product));
                    if !allowed {
                        return Err(bad_request(format!(
                            "choose a product still sold as {name} for {}",
                            terms.name
                        )));
                    }
                    lines.push(Expanded {
                        product_id,
                        quantity: chosen_quantity,
                        branch_id,
                        picked_for: Some(*key),
                        kept_share,
                    });
                }
            }
        }
    }
    Ok(lines)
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
            Some(original) => kept_terms(
                saved
                    .iter()
                    .find(|s| s.original_package_id == original)
                    .expect("checked above"),
            ),
            None => {
                // Cloned, not taken: the same package can be sold twice on
                // one invoice.
                let (found, is_active) = catalog.get(&line.package_id).ok_or_else(|| {
                    bad_request(format!("no package with id {}", line.package_id))
                })?;
                if !is_active {
                    return Err(bad_request(format!("{} is no longer sold", found.name)));
                }
                found.clone()
            }
        });
    }

    let chosen_ids: Vec<Uuid> = input
        .packages
        .iter()
        .flat_map(|line| line.choices.iter().map(|choice| choice.product_id))
        .collect();
    let choice_catalog: HashMap<Uuid, ChoiceProduct> = if chosen_ids.is_empty() {
        HashMap::new()
    } else {
        sqlx::query!(
            "SELECT id, family_id, is_active FROM products WHERE id = ANY($1)",
            &chosen_ids,
        )
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .map(|row| {
            (
                row.id,
                ChoiceProduct {
                    family_id: row.family_id,
                    is_active: row.is_active,
                },
            )
        })
        .collect()
    };
    let expanded = input
        .packages
        .iter()
        .zip(&terms)
        .map(|(line, terms)| expand(terms, line, &choice_catalog))
        .collect::<Result<Vec<_>, _>>()?;

    let product_ids: Vec<Uuid> = expanded
        .iter()
        .flatten()
        .map(|line| line.product_id)
        .collect();
    let list_prices = products::repository::effective_prices(tx, &product_ids).await?;

    let material_ids: Vec<Uuid> = input
        .customers
        .iter()
        .flat_map(|c| &c.orders)
        .filter(|order| order.package_index.is_some())
        .filter_map(|order| order.material_id)
        .collect();
    // The price a fabric sells at: a colour without its own follows its family.
    let fabric_prices = materials::repository::effective_prices(tx, &material_ids).await?;

    let mut sold = Vec::with_capacity(terms.len());
    for (index, ((line, terms), lines)) in
        input.packages.iter().zip(terms).zip(expanded).enumerate()
    {
        let mut values = Vec::new();
        for order in input.customers.iter().flat_map(|c| &c.orders) {
            if order.package_index != Some(index) {
                continue;
            }
            let allowed = order.material_source == MaterialSource::Shop
                && order.material_id.is_some_and(|id| {
                    terms.kept_material_ids.contains(&id)
                        || terms.fabric_price.allows(
                            fabric_prices
                                .get(&id)
                                .copied()
                                .flatten()
                                .map(|(_, normal, _)| normal),
                        )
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
        for product in &lines {
            let value =
                list_prices.get(&product.product_id).copied().unwrap_or(0.0) * product.quantity;
            values.push((value, product.kept_share));
        }

        let choices = terms
            .items
            .iter()
            .filter_map(|item| match item {
                TermItem::Pick {
                    key: PickKey::Choice(id),
                    options,
                    ..
                } => Some((*id, options.clone())),
                _ => None,
            })
            .collect();

        let mut shares = allocate_keeping(terms.price, &values).into_iter();
        for order in input.customers.iter_mut().flat_map(|c| &mut c.orders) {
            if order.package_index == Some(index) {
                order.price = shares.next().expect("one share per line");
            }
        }
        for product in lines {
            let share = shares.next().expect("one share per line");
            input.products.push(CreateProductLineInput {
                original_item_id: None,
                product_id: product.product_id,
                quantity: product.quantity,
                unit_price: (share / product.quantity * 100.0).round() / 100.0,
                branch_id: product.branch_id,
                package_index: Some(index),
                share_total: Some(share),
                package_family_id: match product.picked_for {
                    Some(PickKey::Family(id)) => Some(id),
                    _ => None,
                },
                package_choice_id: match product.picked_for {
                    Some(PickKey::Choice(id)) => Some(id),
                    _ => None,
                },
            });
        }
        sold.push(SoldPackage {
            package_id: line.package_id,
            name: terms.name,
            price: terms.price,
            fabric_price: terms.fabric_price,
            choices,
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
        let id = repository::insert_invoice_package(
            tx,
            invoice_id,
            package.package_id,
            &package.name,
            package.price,
            package.fabric_price,
        )
        .await?;
        for (choice_id, options) in &package.choices {
            let products = options.product_ids.iter().map(|id| (Some(*id), None));
            let families = options.family_ids.iter().map(|id| (None, Some(*id)));
            for (product_id, family_id) in products.chain(families) {
                repository::insert_invoice_package_option(
                    tx, id, *choice_id, product_id, family_id,
                )
                .await?;
            }
        }
        ids.push(id);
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
    fn moving_pieces_between_locations_keeps_each_products_money() {
        use super::{kept_shares, KeptVariant};
        use uuid::Uuid;
        let (s, l, here, there) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let sold = |product_id, branch_id, quantity, share| KeptVariant {
            product_id,
            quantity,
            share,
            branch_id: Some(branch_id),
        };
        // The same size held twice: each line keeps its own share, even
        // listed the other way round, and a swap of locations keeps both.
        let kept = [sold(s, here, 1.0, 10.01), sold(s, there, 1.0, 10.0)];
        assert_eq!(
            kept_shares(&[(s, there, 1.0), (s, here, 1.0)], &kept),
            vec![Some(10.0), Some(10.01)]
        );
        // Gathered into one line, it holds both shares.
        assert_eq!(kept_shares(&[(s, here, 2.0)], &kept), vec![Some(20.01)]);
        // Split apart, each size divides only its own money.
        let kept = [sold(s, here, 2.0, 25.01), sold(l, here, 2.0, 30.0)];
        let split = [
            (s, here, 1.0),
            (s, there, 1.0),
            (l, here, 1.0),
            (l, there, 1.0),
        ];
        assert_eq!(
            kept_shares(&split, &kept),
            vec![Some(12.51), Some(12.5), Some(15.0), Some(15.0)]
        );
        // A changed count is priced afresh.
        assert_eq!(
            kept_shares(&[(s, here, 1.0), (l, here, 3.0)], &kept),
            vec![None, None]
        );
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
