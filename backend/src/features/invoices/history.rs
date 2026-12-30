use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::features::{customers::types::CreateMeasurementInput, returns::types::ReturnedLine};

use super::types::{
    InvoiceEdit, InvoiceEditCustomer, InvoiceEditMaterialLine, InvoiceEditOrder,
    InvoiceEditPackage, InvoiceEditProductLine, InvoicePayment,
};

/// One field that differs between two versions of an invoice. Values are
/// already display-formatted so the stored JSON reads the way the UI shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldChange {
    pub path: String,
    pub label: String,
    pub before: Option<String>,
    pub after: Option<String>,
}

/// A chronological invoice event. Edits carry field diffs; payments,
/// collections, returns and refunds are merged from their existing ledgers.
#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum InvoiceHistoryEntry {
    Created {
        at: DateTime<Utc>,
        actor: Option<String>,
    },
    Edited {
        id: Uuid,
        at: DateTime<Utc>,
        actor: Option<String>,
        changes: Vec<FieldChange>,
        total_before: Option<f64>,
        total_after: Option<f64>,
    },
    Payment {
        id: Uuid,
        at: DateTime<Utc>,
        actor: Option<String>,
        amount: f64,
        payment_type: Option<String>,
        order_id: Option<Uuid>,
    },
    Collection {
        order_id: Uuid,
        order_number: i64,
        at: DateTime<Utc>,
    },
    /// A manager's reversal of a collection recorded by mistake.
    Uncollection {
        id: Uuid,
        order_id: Uuid,
        order_number: i64,
        at: DateTime<Utc>,
        actor: String,
        reason: String,
    },
    Return {
        id: Uuid,
        at: DateTime<Utc>,
        actor: String,
        return_kind: String,
        reason: String,
        amount: f64,
        lines: Vec<ReturnedLine>,
    },
    Refund {
        id: Uuid,
        at: DateTime<Utc>,
        actor: String,
        reason: String,
        amount: f64,
        payment_type: String,
        gift_card_code: Option<String>,
    },
    /// A manager's edit (`action: "edited"`) or removal (`"removed"`) of a
    /// recorded payment. `amountAfter`/`paymentTypeAfter` are absent after a
    /// removal.
    Correction {
        id: Uuid,
        at: DateTime<Utc>,
        actor: String,
        payment_id: Uuid,
        action: String,
        reason: String,
        amount_before: f64,
        amount_after: Option<f64>,
        payment_type_before: Option<String>,
        payment_type_after: Option<String>,
        branch_before: Option<String>,
        branch_after: Option<String>,
    },
}

impl InvoiceHistoryEntry {
    pub fn occurred_at(&self) -> DateTime<Utc> {
        match self {
            Self::Created { at, .. }
            | Self::Edited { at, .. }
            | Self::Payment { at, .. }
            | Self::Collection { at, .. }
            | Self::Uncollection { at, .. }
            | Self::Return { at, .. }
            | Self::Refund { at, .. }
            | Self::Correction { at, .. } => *at,
        }
    }
}

/// Maps each rebuilt row's new id back to the original id the client sent, so
/// an unchanged line is reported as the same line rather than an unrelated
/// add/remove pair.
#[derive(Default)]
pub struct EditIdentity {
    pub orders: HashMap<Uuid, Uuid>,
    pub items: HashMap<Uuid, Uuid>,
    pub packages: HashMap<Uuid, Uuid>,
}

/// Diffs two edit snapshots, matching rebuilt rows through `identity`.
pub fn diff_invoice_edits(
    before: &InvoiceEdit,
    after: &InvoiceEdit,
    identity: &EditIdentity,
) -> Vec<FieldChange> {
    let mut changes = Vec::new();
    diff_header(&mut changes, before, after);
    let membership = PackageMembership::new(before, after, &identity.packages);
    diff_customers(&mut changes, before, after, &identity.orders, &membership);
    diff_packages(&mut changes, before, after, &identity.packages);
    let item_identity = &identity.items;
    diff_products(&mut changes, before, after, item_identity);
    diff_materials(&mut changes, before, after, item_identity);
    diff_gift_cards(&mut changes, before, after);
    diff_redemptions(&mut changes, before, after);
    changes
}

fn diff_header(changes: &mut Vec<FieldChange>, before: &InvoiceEdit, after: &InvoiceEdit) {
    change(
        changes,
        "header.targetDate",
        "Target date",
        opt_date_str(&before.target_date).as_deref(),
        opt_date_str(&after.target_date).as_deref(),
    );
    change(
        changes,
        "header.discount",
        "Discount",
        num(before.discount).as_deref(),
        num(after.discount).as_deref(),
    );
    change(
        changes,
        "header.discountUnit",
        "Discount unit",
        Some(before.discount_unit.as_str()),
        Some(after.discount_unit.as_str()),
    );
    change(
        changes,
        "header.collectionMethod",
        "Collection method",
        Some(before.collection_method.as_str()),
        Some(after.collection_method.as_str()),
    );
    change(
        changes,
        "header.branchId",
        "Pickup location",
        opt_str(&before.branch_name).as_deref(),
        opt_str(&after.branch_name).as_deref(),
    );
    change(
        changes,
        "header.issuingBranchId",
        "Issuing location",
        opt_str(&before.issuing_branch_name).as_deref(),
        opt_str(&after.issuing_branch_name).as_deref(),
    );
    change(
        changes,
        "header.deliveryCharge",
        "Delivery charge",
        num(before.delivery_charge).as_deref(),
        num(after.delivery_charge).as_deref(),
    );
    if before.customer_id != after.customer_id {
        changes.push(FieldChange {
            path: "header.customerId".into(),
            label: "Buyer".into(),
            before: buyer_label(before),
            after: buyer_label(after),
        });
    }
}

fn buyer_label(edit: &InvoiceEdit) -> Option<String> {
    let id = edit.customer_id?;
    Some(
        edit.buyer_name
            .clone()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| id.to_string()),
    )
}

/// A package's products with their total quantities and names, by product: how
/// many lines hold them, or where those come off, is not a change of contents.
fn package_products(package: &InvoiceEditPackage) -> BTreeMap<Uuid, (f64, &str)> {
    let mut products = BTreeMap::new();
    for line in &package.products {
        products
            .entry(line.product_id)
            .or_insert((0.0, line.name.as_str()))
            .0 += line.quantity;
    }
    products
}

/// "1 × Cap, 2 × Shemagh M" — sorted, so only a real swap reads as a change.
/// `with_ids` adds each product's id, for a swap between two products that
/// share a name.
fn package_contents(package: &InvoiceEditPackage, with_ids: bool) -> String {
    let mut lines: Vec<String> = package_products(package)
        .into_iter()
        .map(|(id, (quantity, name))| match with_ids {
            true => format!("{quantity} × {name} ({id})"),
            false => format!("{quantity} × {name}"),
        })
        .collect();
    lines.sort();
    lines.join(", ")
}

/// What a package holds, by product id and quantity: what decides whether
/// its contents changed, whatever the products are called.
fn package_identity(package: &InvoiceEditPackage) -> Vec<(Uuid, i64)> {
    package_products(package)
        .into_iter()
        .map(|(id, (quantity, _))| (id, (quantity * 100.0).round() as i64))
        .collect()
}

/// Where one product of a package comes off: "Riffa", or "1 × Manama, 1 ×
/// Riffa" when its pieces come from several locations.
fn package_product_location(package: &InvoiceEditPackage, product_id: Uuid) -> Option<String> {
    let mut places: BTreeMap<&str, f64> = BTreeMap::new();
    for line in &package.products {
        if let (true, Some(name)) = (line.product_id == product_id, &line.branch_name) {
            *places.entry(name).or_default() += line.quantity;
        }
    }
    match places.len() {
        0 => None,
        1 => places.keys().next().map(|name| (*name).to_owned()),
        _ => Some(
            places
                .iter()
                .map(|(name, quantity)| format!("{quantity} × {name}"))
                .collect::<Vec<_>>()
                .join(", "),
        ),
    }
}

/// A kept package keeps its price, so only where its products come off and
/// which variants were chosen for it can change; packages added or dropped
/// are reported by name.
fn diff_packages(
    changes: &mut Vec<FieldChange>,
    before: &InvoiceEdit,
    after: &InvoiceEdit,
    identity: &HashMap<Uuid, Uuid>,
) {
    let before_by_id: HashMap<Uuid, &InvoiceEditPackage> = before
        .packages
        .iter()
        .map(|package| (package.original_package_id, package))
        .collect();
    let after_by_id: HashMap<Uuid, &InvoiceEditPackage> = after
        .packages
        .iter()
        .map(|package| {
            (
                identity
                    .get(&package.original_package_id)
                    .copied()
                    .unwrap_or(package.original_package_id),
                package,
            )
        })
        .collect();

    for (id, package) in &before_by_id {
        let path = format!("packages[{id}]");
        let Some(updated) = after_by_id.get(id) else {
            changes.push(FieldChange {
                path,
                label: "Package".into(),
                before: Some(package.name.clone()),
                after: None,
            });
            continue;
        };
        let held = package_products(package);
        for (product_id, (_, name)) in package_products(updated) {
            let was = package_product_location(package, product_id);
            let now = package_product_location(updated, product_id);
            // A product swapped in is reported with the contents; its location
            // is news only if the package took nothing from there before.
            let from_known_place = package.products.iter().any(|line| line.branch_name == now);
            if !held.contains_key(&product_id) && from_known_place {
                continue;
            }
            change(
                changes,
                format!("{path}.products[{product_id}].location"),
                &format!("{name} location"),
                was.as_deref(),
                now.as_deref(),
            );
        }
        if package_identity(package) != package_identity(updated) {
            let mut before = package_contents(package, false);
            let mut after = package_contents(updated, false);
            if before == after {
                before = package_contents(package, true);
                after = package_contents(updated, true);
            }
            change(
                changes,
                format!("{path}.contents"),
                "Package contents",
                Some(&before),
                Some(&after),
            );
        }
    }

    for (id, package) in &after_by_id {
        if !before_by_id.contains_key(id) {
            changes.push(FieldChange {
                path: format!("packages[{id}]"),
                label: "Package".into(),
                before: None,
                after: Some(package.name.clone()),
            });
        }
    }
}

/// Which package a garment belongs to, as a label both snapshots agree on: a
/// rebuilt package is folded back to its original id, so an unchanged package
/// reads the same on both sides. Packages are named; when several share a
/// name each gets a number, so garments swapping between two identical
/// packages still read as a change.
struct PackageMembership<'a> {
    identity: &'a HashMap<Uuid, Uuid>,
    labels: HashMap<Uuid, String>,
}

impl<'a> PackageMembership<'a> {
    fn new(before: &InvoiceEdit, after: &InvoiceEdit, identity: &'a HashMap<Uuid, Uuid>) -> Self {
        let normalize = |id: Uuid| identity.get(&id).copied().unwrap_or(id);
        let mut packages: Vec<(Uuid, &str)> = before
            .packages
            .iter()
            .map(|p| (p.original_package_id, p.name.as_str()))
            .collect();
        for package in &after.packages {
            let id = normalize(package.original_package_id);
            if !packages.iter().any(|(known, _)| *known == id) {
                packages.push((id, package.name.as_str()));
            }
        }
        let mut seen: HashMap<&str, usize> = HashMap::new();
        let mut labels = HashMap::new();
        for (id, name) in &packages {
            let shared = packages.iter().filter(|(_, other)| other == name).count() > 1;
            let n = seen.entry(name).or_default();
            *n += 1;
            let label = if shared {
                format!("{name} #{n}")
            } else {
                (*name).to_owned()
            };
            labels.insert(*id, label);
        }
        Self { identity, labels }
    }

    fn label(&self, package_key: Option<Uuid>, rebuilt: bool) -> Option<String> {
        let key = package_key?;
        let key = if rebuilt {
            self.identity.get(&key).copied().unwrap_or(key)
        } else {
            key
        };
        Some(
            self.labels
                .get(&key)
                .cloned()
                .unwrap_or_else(|| key.to_string()),
        )
    }
}

fn diff_customers(
    changes: &mut Vec<FieldChange>,
    before: &InvoiceEdit,
    after: &InvoiceEdit,
    order_identity: &HashMap<Uuid, Uuid>,
    membership: &PackageMembership,
) {
    let before_by_id = blocks_by_customer(&before.customers);
    let after_by_id = blocks_by_customer(&after.customers);

    for (id, blocks) in &before_by_id {
        let customer = blocks[0];
        let Some(updated_blocks) = after_by_id.get(id) else {
            changes.push(FieldChange {
                path: format!("customers[{id}]"),
                label: "Customer".into(),
                before: Some(customer_label(customer)),
                after: None,
            });
            continue;
        };
        let updated = updated_blocks[0];
        let base = format!("customers[{id}]");
        change(
            changes,
            format!("{base}.name"),
            "Customer name",
            Some(customer.customer_name.as_str()),
            Some(updated.customer_name.as_str()),
        );
        change(
            changes,
            format!("{base}.mobile"),
            "Customer mobile",
            Some(customer.customer_mobile_no.as_str()),
            Some(updated.customer_mobile_no.as_str()),
        );
        change(
            changes,
            format!("{base}.address"),
            "Customer address",
            opt_str(&customer.customer_address).as_deref(),
            opt_str(&updated.customer_address).as_deref(),
        );
        diff_measurement_blocks(changes, &base, blocks, updated_blocks, order_identity);
        diff_orders(
            changes,
            &base,
            &block_orders(blocks),
            &block_orders(updated_blocks),
            order_identity,
            membership,
        );
    }

    for (id, blocks) in &after_by_id {
        if !before_by_id.contains_key(id) {
            changes.push(FieldChange {
                path: format!("customers[{id}]"),
                label: "Customer".into(),
                before: None,
                after: Some(customer_label(blocks[0])),
            });
        }
    }
}

fn block_orders<'a>(blocks: &[&'a InvoiceEditCustomer]) -> Vec<&'a InvoiceEditOrder> {
    blocks
        .iter()
        .flat_map(|block| block.orders.iter())
        .collect()
}

/// A customer can appear in several blocks, one per measurement their
/// garments were cut to; keep every block, in order.
fn blocks_by_customer(
    customers: &[InvoiceEditCustomer],
) -> HashMap<Uuid, Vec<&InvoiceEditCustomer>> {
    let mut grouped: HashMap<Uuid, Vec<&InvoiceEditCustomer>> = HashMap::new();
    for block in customers {
        grouped
            .entry(block.existing_customer_id)
            .or_default()
            .push(block);
    }
    grouped
}

/// Compares a customer's measurements block by block. With one block on each
/// side they are compared directly; otherwise a block is paired with the
/// rebuilt block holding any of its garments, so a change to one block's
/// measurements is not lost or compared against another block's.
fn diff_measurement_blocks(
    changes: &mut Vec<FieldChange>,
    base: &str,
    before: &[&InvoiceEditCustomer],
    after: &[&InvoiceEditCustomer],
    order_identity: &HashMap<Uuid, Uuid>,
) {
    if let ([before], [after]) = (before, after) {
        changes.extend(measurement_changes(
            &format!("{base}.measurement"),
            &before.measurement,
            &after.measurement,
        ));
        return;
    }
    for (index, block) in before.iter().enumerate() {
        let garments: std::collections::HashSet<Uuid> = block
            .orders
            .iter()
            .map(|order| order.original_order_id)
            .collect();
        let paired = after.iter().find(|candidate| {
            candidate.orders.iter().any(|order| {
                let original = order_identity
                    .get(&order.original_order_id)
                    .copied()
                    .unwrap_or(order.original_order_id);
                garments.contains(&original)
            })
        });
        if let Some(paired) = paired {
            let key = block
                .measurement_id
                .map(|id| id.to_string())
                .unwrap_or_else(|| index.to_string());
            changes.extend(measurement_changes(
                &format!("{base}.measurements[{key}]"),
                &block.measurement,
                &paired.measurement,
            ));
        }
    }
}

fn diff_orders(
    changes: &mut Vec<FieldChange>,
    base: &str,
    before: &[&InvoiceEditOrder],
    after: &[&InvoiceEditOrder],
    order_identity: &HashMap<Uuid, Uuid>,
    membership: &PackageMembership,
) {
    let before_by_id: HashMap<Uuid, &InvoiceEditOrder> =
        before.iter().map(|o| (o.original_order_id, *o)).collect();
    let after_by_id: HashMap<Uuid, &InvoiceEditOrder> = after
        .iter()
        .map(|o| {
            (
                order_identity
                    .get(&o.original_order_id)
                    .copied()
                    .unwrap_or(o.original_order_id),
                *o,
            )
        })
        .collect();

    for (id, order) in &before_by_id {
        let Some(updated) = after_by_id.get(id) else {
            changes.push(FieldChange {
                path: format!("{base}.orders[{id}]"),
                label: "Garment".into(),
                before: Some(order_label(order)),
                after: None,
            });
            continue;
        };
        let path = format!("{base}.orders[{id}]");
        change(
            changes,
            format!("{path}.package"),
            "Package",
            membership.label(order.package_key, false).as_deref(),
            membership.label(updated.package_key, true).as_deref(),
        );
        order_changes(changes, &path, order, updated);
    }

    for (id, order) in &after_by_id {
        if !before_by_id.contains_key(id) {
            changes.push(FieldChange {
                path: format!("{base}.orders[{id}]"),
                label: "Garment".into(),
                before: None,
                after: Some(order_label(order)),
            });
        }
    }
}

fn order_changes(
    changes: &mut Vec<FieldChange>,
    path: &str,
    before: &InvoiceEditOrder,
    after: &InvoiceEditOrder,
) {
    change(
        changes,
        format!("{path}.materialSource"),
        "Material source",
        Some(before.material_source.as_str()),
        Some(after.material_source.as_str()),
    );
    change(
        changes,
        format!("{path}.material"),
        "Material",
        text(&before.material_name).as_deref(),
        text(&after.material_name).as_deref(),
    );
    change(
        changes,
        format!("{path}.customerMaterialDescription"),
        "Customer material description",
        opt_str(&before.customer_material_description).as_deref(),
        opt_str(&after.customer_material_description).as_deref(),
    );
    change(
        changes,
        format!("{path}.materialAmount"),
        "Material amount",
        num(before.material_amount).as_deref(),
        num(after.material_amount).as_deref(),
    );
    change(
        changes,
        format!("{path}.productionLocation"),
        "Production location",
        opt_str(&before.production_location_name).as_deref(),
        opt_str(&after.production_location_name).as_deref(),
    );
    change(
        changes,
        format!("{path}.materialLocation"),
        "Material source location",
        opt_str(&before.material_location_name).as_deref(),
        opt_str(&after.material_location_name).as_deref(),
    );
    change(
        changes,
        format!("{path}.basePrice"),
        "Base price",
        num(before.base_price).as_deref(),
        num(after.base_price).as_deref(),
    );
    change(
        changes,
        format!("{path}.price"),
        "Price",
        num(before.price).as_deref(),
        num(after.price).as_deref(),
    );
    change(
        changes,
        format!("{path}.urgent"),
        "Urgent",
        bool_str(before.is_urgent).as_deref(),
        bool_str(after.is_urgent).as_deref(),
    );
    change(
        changes,
        format!("{path}.urgentCharge"),
        "Urgent charge",
        num(before.urgent_charge).as_deref(),
        num(after.urgent_charge).as_deref(),
    );
    for (field, label) in [
        ("thobeType", "Thobe type"),
        ("fPocket", "Front pocket"),
        ("sPocket", "Side pocket"),
        ("collar", "Collar"),
        ("sleeve", "Sleeve"),
        ("patti", "Patti"),
        ("emd", "EMD"),
        ("moreDetails", "Notes"),
    ] {
        change(
            changes,
            format!("{path}.{field}"),
            label,
            opt_str(&design_slot(before, field)).as_deref(),
            opt_str(&design_slot(after, field)).as_deref(),
        );
    }
}

fn design_slot(order: &InvoiceEditOrder, field: &str) -> Option<String> {
    match field {
        "thobeType" => order.thobe_type.clone(),
        "fPocket" => order.f_pocket.clone(),
        "sPocket" => order.s_pocket.clone(),
        "collar" => order.collar.clone(),
        "sleeve" => order.sleeve.clone(),
        "patti" => order.patti.clone(),
        "emd" => order.emd.clone(),
        _ => order.more_details.clone(),
    }
}

fn diff_products(
    changes: &mut Vec<FieldChange>,
    before: &InvoiceEdit,
    after: &InvoiceEdit,
    identity: &HashMap<Uuid, Uuid>,
) {
    let before_by_id: HashMap<Uuid, &InvoiceEditProductLine> = before
        .products
        .iter()
        .map(|line| (line.original_item_id, line))
        .collect();
    let after_by_id: HashMap<Uuid, &InvoiceEditProductLine> = after
        .products
        .iter()
        .map(|line| {
            (
                identity
                    .get(&line.original_item_id)
                    .copied()
                    .unwrap_or(line.original_item_id),
                line,
            )
        })
        .collect();

    for (id, line) in &before_by_id {
        let path = format!("products[{id}]");
        let Some(updated) = after_by_id.get(id) else {
            changes.push(FieldChange {
                path,
                label: "Product".into(),
                before: Some(line.product_name.clone()),
                after: None,
            });
            continue;
        };
        change(
            changes,
            format!("{path}.description"),
            "Description",
            text(&line.product_name).as_deref(),
            text(&updated.product_name).as_deref(),
        );
        change(
            changes,
            format!("{path}.quantity"),
            "Quantity",
            num(line.quantity).as_deref(),
            num(updated.quantity).as_deref(),
        );
        change(
            changes,
            format!("{path}.unitPrice"),
            "Unit price",
            num(line.unit_price).as_deref(),
            num(updated.unit_price).as_deref(),
        );
        change(
            changes,
            format!("{path}.location"),
            "Location",
            opt_str(&line.branch_name).as_deref(),
            opt_str(&updated.branch_name).as_deref(),
        );
    }

    for (id, line) in &after_by_id {
        if !before_by_id.contains_key(id) {
            changes.push(FieldChange {
                path: format!("products[{id}]"),
                label: "Product".into(),
                before: None,
                after: Some(line.product_name.clone()),
            });
        }
    }
}

fn diff_materials(
    changes: &mut Vec<FieldChange>,
    before: &InvoiceEdit,
    after: &InvoiceEdit,
    identity: &HashMap<Uuid, Uuid>,
) {
    let before_by_id: HashMap<Uuid, &InvoiceEditMaterialLine> = before
        .materials
        .iter()
        .map(|line| (line.original_item_id, line))
        .collect();
    let after_by_id: HashMap<Uuid, &InvoiceEditMaterialLine> = after
        .materials
        .iter()
        .map(|line| {
            (
                identity
                    .get(&line.original_item_id)
                    .copied()
                    .unwrap_or(line.original_item_id),
                line,
            )
        })
        .collect();

    for (id, line) in &before_by_id {
        let path = format!("materials[{id}]");
        let Some(updated) = after_by_id.get(id) else {
            changes.push(FieldChange {
                path,
                label: "Material".into(),
                before: Some(line.material_name.clone()),
                after: None,
            });
            continue;
        };
        change(
            changes,
            format!("{path}.description"),
            "Description",
            text(&line.material_name).as_deref(),
            text(&updated.material_name).as_deref(),
        );
        change(
            changes,
            format!("{path}.quantity"),
            "Quantity",
            num(line.quantity).as_deref(),
            num(updated.quantity).as_deref(),
        );
        change(
            changes,
            format!("{path}.lineTotal"),
            "Total price",
            num(line.line_total).as_deref(),
            num(updated.line_total).as_deref(),
        );
        change(
            changes,
            format!("{path}.location"),
            "Location",
            opt_str(&line.branch_name).as_deref(),
            opt_str(&updated.branch_name).as_deref(),
        );
    }

    for (id, line) in &after_by_id {
        if !before_by_id.contains_key(id) {
            changes.push(FieldChange {
                path: format!("materials[{id}]"),
                label: "Material".into(),
                before: None,
                after: Some(line.material_name.clone()),
            });
        }
    }
}

fn diff_gift_cards(changes: &mut Vec<FieldChange>, before: &InvoiceEdit, after: &InvoiceEdit) {
    let before_by_code: HashMap<&str, _> = before
        .gift_cards
        .iter()
        .map(|card| (card.code.as_str(), card))
        .collect();
    let after_by_code: HashMap<&str, _> = after
        .gift_cards
        .iter()
        .map(|card| (card.code.as_str(), card))
        .collect();

    for (code, card) in &before_by_code {
        let path = format!("giftCards[{code}]");
        let Some(updated) = after_by_code.get(code) else {
            changes.push(FieldChange {
                path,
                label: "Gift card".into(),
                before: gift_card_label(card.code.as_str(), card.amount),
                after: None,
            });
            continue;
        };
        change(
            changes,
            format!("{path}.amount"),
            "Gift card amount",
            num(card.amount).as_deref(),
            num(updated.amount).as_deref(),
        );
        change(
            changes,
            format!("{path}.boughtFor"),
            "Bought for",
            opt_str(&card.bought_for).as_deref(),
            opt_str(&updated.bought_for).as_deref(),
        );
        change(
            changes,
            format!("{path}.recipientPhone"),
            "Recipient phone",
            opt_str(&card.recipient_phone).as_deref(),
            opt_str(&updated.recipient_phone).as_deref(),
        );
        change(
            changes,
            format!("{path}.expiresOn"),
            "Expires on",
            opt_date_str(&card.expires_on).as_deref(),
            opt_date_str(&updated.expires_on).as_deref(),
        );
    }

    for (code, card) in &after_by_code {
        if !before_by_code.contains_key(code) {
            changes.push(FieldChange {
                path: format!("giftCards[{code}]"),
                label: "Gift card".into(),
                before: None,
                after: gift_card_label(card.code.as_str(), card.amount),
            });
        }
    }
}

fn diff_redemptions(changes: &mut Vec<FieldChange>, before: &InvoiceEdit, after: &InvoiceEdit) {
    let before_by_code: HashMap<&str, _> = before
        .gift_card_redemptions
        .iter()
        .map(|redemption| (redemption.code.as_str(), redemption))
        .collect();
    let after_by_code: HashMap<&str, _> = after
        .gift_card_redemptions
        .iter()
        .map(|redemption| (redemption.code.as_str(), redemption))
        .collect();

    for (code, redemption) in &before_by_code {
        let path = format!("redemptions[{code}]");
        let Some(updated) = after_by_code.get(code) else {
            changes.push(FieldChange {
                path,
                label: "Gift card redeemed".into(),
                before: num(redemption.amount),
                after: None,
            });
            continue;
        };
        change(
            changes,
            format!("{path}.amount"),
            "Redeemed amount",
            num(redemption.amount).as_deref(),
            num(updated.amount).as_deref(),
        );
    }

    for (code, redemption) in &after_by_code {
        if !before_by_code.contains_key(code) {
            changes.push(FieldChange {
                path: format!("redemptions[{code}]"),
                label: "Gift card redeemed".into(),
                before: None,
                after: num(redemption.amount),
            });
        }
    }
}

fn measurement_changes(
    base: &str,
    before: &CreateMeasurementInput,
    after: &CreateMeasurementInput,
) -> Vec<FieldChange> {
    let fields: [(&str, &str, Option<String>, Option<String>); 30] = [
        (
            "date",
            "Date",
            opt_date_str(&Some(before.date)),
            opt_date_str(&Some(after.date)),
        ),
        (
            "type",
            "Type",
            opt_str(&before.r#type),
            opt_str(&after.r#type),
        ),
        ("fit", "Fit", opt_str(&before.fit), opt_str(&after.fit)),
        (
            "frontHeight",
            "Front height",
            opt_measure(&before.front_height),
            opt_measure(&after.front_height),
        ),
        (
            "backHeight",
            "Back height",
            opt_measure(&before.back_height),
            opt_measure(&after.back_height),
        ),
        (
            "chest",
            "Chest",
            opt_measure(&before.chest),
            opt_measure(&after.chest),
        ),
        (
            "waist",
            "Waist",
            opt_measure(&before.waist),
            opt_measure(&after.waist),
        ),
        (
            "hip",
            "Hip",
            opt_measure(&before.hip),
            opt_measure(&after.hip),
        ),
        (
            "shoulder",
            "Shoulder",
            opt_measure(&before.shoulder),
            opt_measure(&after.shoulder),
        ),
        (
            "shoulderDown",
            "Shoulder down",
            opt_measure(&before.shoulder_down),
            opt_measure(&after.shoulder_down),
        ),
        (
            "sleeveLength",
            "Sleeve length",
            opt_str(&before.sleeve_length),
            opt_str(&after.sleeve_length),
        ),
        (
            "neckSize",
            "Neck size",
            opt_measure(&before.neck_size),
            opt_measure(&after.neck_size),
        ),
        (
            "openHand",
            "Open hand",
            opt_measure(&before.open_hand),
            opt_measure(&after.open_hand),
        ),
        (
            "chestUp",
            "Chest up",
            opt_measure(&before.chest_up),
            opt_measure(&after.chest_up),
        ),
        (
            "cuffWidth",
            "Cuff width",
            opt_measure(&before.cuff_width),
            opt_measure(&after.cuff_width),
        ),
        (
            "cuffSize",
            "Cuff size",
            opt_measure(&before.cuff_size),
            opt_measure(&after.cuff_size),
        ),
        (
            "neckWidth",
            "Neck width",
            opt_measure(&before.neck_width),
            opt_measure(&after.neck_width),
        ),
        (
            "armhole",
            "Armhole",
            opt_str(&before.armhole),
            opt_str(&after.armhole),
        ),
        (
            "foWidth",
            "FO width",
            opt_measure(&before.fo_width),
            opt_measure(&after.fo_width),
        ),
        ("fo", "FO", opt_measure(&before.fo), opt_measure(&after.fo)),
        (
            "bottom",
            "Bottom",
            opt_str(&before.bottom),
            opt_str(&after.bottom),
        ),
        (
            "bottomFold",
            "Bottom fold",
            opt_measure(&before.bottom_fold),
            opt_measure(&after.bottom_fold),
        ),
        (
            "fullBody",
            "Full body",
            opt_measure(&before.full_body),
            opt_measure(&after.full_body),
        ),
        (
            "sleeveHalf",
            "Sleeve half",
            opt_str(&before.sleeve_half),
            opt_str(&after.sleeve_half),
        ),
        (
            "openFold",
            "Open fold",
            opt_measure(&before.open_fold),
            opt_measure(&after.open_fold),
        ),
        (
            "frontPocketLength",
            "Front pocket length",
            opt_measure(&before.front_pocket_length),
            opt_measure(&after.front_pocket_length),
        ),
        (
            "frontPocketLengthByWidth",
            "Front pocket L×W",
            opt_str(&before.front_pocket_length_by_width),
            opt_str(&after.front_pocket_length_by_width),
        ),
        (
            "sidePocket",
            "Side pocket",
            opt_measure(&before.side_pocket),
            opt_measure(&after.side_pocket),
        ),
        (
            "sidePocketLengthByWidth",
            "Side pocket L×W",
            opt_str(&before.side_pocket_length_by_width),
            opt_str(&after.side_pocket_length_by_width),
        ),
        (
            "mobilePocketLengthByWidth",
            "Mobile pocket L×W",
            opt_str(&before.mobile_pocket_length_by_width),
            opt_str(&after.mobile_pocket_length_by_width),
        ),
    ];

    let mut changes = Vec::new();
    for (field, label, before_value, after_value) in fields {
        change(
            &mut changes,
            format!("{base}.{field}"),
            label,
            before_value.as_deref(),
            after_value.as_deref(),
        );
    }
    changes
}

fn change(
    changes: &mut Vec<FieldChange>,
    path: impl AsRef<str>,
    label: &str,
    before: Option<&str>,
    after: Option<&str>,
) {
    if before == after {
        return;
    }
    changes.push(FieldChange {
        path: path.as_ref().to_owned(),
        label: label.into(),
        before: before.map(str::to_owned),
        after: after.map(str::to_owned),
    });
}

fn customer_label(customer: &InvoiceEditCustomer) -> String {
    format!(
        "{} ({})",
        customer.customer_name, customer.customer_mobile_no
    )
}

fn order_label(order: &InvoiceEditOrder) -> String {
    if order.material_name.is_empty() {
        order.material_source.clone()
    } else {
        order.material_name.clone()
    }
}

fn gift_card_label(code: &str, amount: f64) -> Option<String> {
    Some(format!("{code} ({})", num(amount).unwrap_or_default()))
}

fn opt_str(value: &Option<String>) -> Option<String> {
    value.clone().filter(|value| !value.is_empty())
}

fn text(value: &str) -> Option<String> {
    if value.is_empty() {
        None
    } else {
        Some(value.to_owned())
    }
}

fn num(value: f64) -> Option<String> {
    Some(format!("{value:.2}"))
}

/// Measurements are stored to three decimals (eighth-inch fractions), so they
/// are compared and shown at that precision, without trailing zeros.
fn opt_measure(value: &Option<f64>) -> Option<String> {
    value.map(|value| {
        let text = format!("{value:.3}");
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    })
}

fn bool_str(value: bool) -> Option<String> {
    Some(if value { "Yes" } else { "No" }.into())
}

fn opt_date_str(value: &Option<NaiveDate>) -> Option<String> {
    value.map(|date| date.to_string())
}

/// Payments already carry their own actor and timestamp; this helper lets the
/// history service build entries straight from the ledger row.
pub fn correction_entry(record: super::types::PaymentCorrectionRecord) -> InvoiceHistoryEntry {
    InvoiceHistoryEntry::Correction {
        id: record.id,
        at: record.occurred_at,
        actor: record.actor,
        payment_id: record.payment_id,
        action: record.action,
        reason: record.reason,
        amount_before: record.amount_before,
        amount_after: record.amount_after,
        payment_type_before: record.payment_type_before,
        payment_type_after: record.payment_type_after,
        branch_before: record.branch_before,
        branch_after: record.branch_after,
    }
}

/// The payment timeline: each payment as it was first taken, at its own time,
/// followed by any corrections made to it. The ledger row holds the corrected
/// values (or is gone, once removed), so a corrected payment's original amount
/// and method come from its earliest correction, and a removed payment is
/// rebuilt from the correction that removed it.
pub fn payment_entries(
    payments: Vec<InvoicePayment>,
    corrections: Vec<super::types::PaymentCorrectionRecord>,
) -> Vec<InvoiceHistoryEntry> {
    let mut first: HashMap<Uuid, &super::types::PaymentCorrectionRecord> = HashMap::new();
    for record in &corrections {
        let earliest = first.entry(record.payment_id).or_insert(record);
        if (record.occurred_at, record.id) < (earliest.occurred_at, earliest.id) {
            *earliest = record;
        }
    }

    let mut entries = Vec::with_capacity(payments.len() + corrections.len());
    let mut on_ledger = std::collections::HashSet::new();
    for payment in payments {
        on_ledger.insert(payment.id);
        let (amount, payment_type) = match first.get(&payment.id) {
            Some(original) => (original.amount_before, original.payment_type_before.clone()),
            None => (payment.amount, payment.payment_type),
        };
        entries.push(InvoiceHistoryEntry::Payment {
            id: payment.id,
            at: payment.paid_at,
            actor: payment.recorded_by,
            amount,
            payment_type,
            order_id: payment.order_id,
        });
    }
    for (payment_id, original) in &first {
        if !on_ledger.contains(payment_id) {
            entries.push(InvoiceHistoryEntry::Payment {
                id: *payment_id,
                at: original.paid_at,
                actor: original.recorded_by.clone(),
                amount: original.amount_before,
                payment_type: original.payment_type_before.clone(),
                order_id: original.order_id,
            });
        }
    }
    entries.extend(corrections.into_iter().map(correction_entry));
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::invoices::types::{
        InvoiceEditCustomer, InvoiceEditGiftCardLine, InvoiceEditPackageProduct,
        InvoiceEditRedemption,
    };
    use serde_json::json;

    fn measurement() -> CreateMeasurementInput {
        serde_json::from_value(json!({"date":"2026-01-01","chest":40.0})).unwrap()
    }

    fn order(id: Uuid, price: f64) -> InvoiceEditOrder {
        InvoiceEditOrder {
            original_order_id: id,
            is_urgent: false,
            base_price: price,
            urgent_charge: 0.0,
            material_source: "customer".into(),
            material_id: None,
            customer_material_description: Some("Customer cotton".into()),
            material_name: "Customer cotton".into(),
            material_unit: "meters".into(),
            material_amount: 3.0,
            production_location_id: None,
            production_location_name: None,
            material_location_id: None,
            material_location_name: None,
            stock_quantity: None,
            price,
            thobe_type: None,
            f_pocket: None,
            s_pocket: None,
            collar: None,
            sleeve: None,
            patti: None,
            emd: None,
            more_details: None,
            design_group: None,
            package_key: None,
        }
    }

    fn customer(id: Uuid, orders: Vec<InvoiceEditOrder>) -> InvoiceEditCustomer {
        InvoiceEditCustomer {
            existing_customer_id: id,
            customer_number: 1,
            customer_name: "Buyer".into(),
            customer_mobile_no: "33112233".into(),
            customer_address: None,
            measurement_id: Some(Uuid::new_v4()),
            measurement: measurement(),
            orders,
        }
    }

    fn edit(customers: Vec<InvoiceEditCustomer>) -> InvoiceEdit {
        InvoiceEdit {
            delivery_charge: 0.0,
            issuing_branch_id: None,
            issuing_branch_name: None,
            vat_rate: 0.1,
            urgent_charge: 0.0,
            collection_method: "pickup".into(),
            id: Uuid::new_v4(),
            invoice_number: 1,
            date: Utc::now(),
            target_date: None,
            branch_id: None,
            branch_name: None,
            discount: 0.0,
            discount_unit: "amount".into(),
            payments: vec![],
            customer_id: None,
            buyer_name: None,
            customers,
            packages: vec![],
            products: vec![],
            materials: vec![],
            gift_cards: vec![],
            gift_card_redemptions: vec![],
        }
    }

    #[test]
    fn identical_states_produce_no_changes() {
        let customer_id = Uuid::new_v4();
        let order_id = Uuid::new_v4();
        let before = edit(vec![customer(customer_id, vec![order(order_id, 100.0)])]);
        let after = edit(vec![customer(customer_id, vec![order(order_id, 100.0)])]);
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        assert!(changes.is_empty());
    }

    #[test]
    fn header_changes_are_recorded() {
        let before = edit(vec![]);
        let mut after = edit(vec![]);
        after.discount = 5.0;
        after.collection_method = "delivery".into();
        after.delivery_charge = 3.0;
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        let paths: Vec<&str> = changes.iter().map(|c| c.path.as_str()).collect();
        assert!(paths.contains(&"header.discount"));
        assert!(paths.contains(&"header.collectionMethod"));
        assert!(paths.contains(&"header.deliveryCharge"));
        let discount = changes
            .iter()
            .find(|c| c.path == "header.discount")
            .unwrap();
        assert_eq!(discount.before.as_deref(), Some("0.00"));
        assert_eq!(discount.after.as_deref(), Some("5.00"));
    }

    #[test]
    fn kept_order_matches_by_original_id_even_when_rebuilt_with_a_new_id() {
        let customer_id = Uuid::new_v4();
        let old_id = Uuid::new_v4();
        let new_id = Uuid::new_v4();
        let before = edit(vec![customer(customer_id, vec![order(old_id, 100.0)])]);
        let after = edit(vec![customer(customer_id, vec![order(new_id, 120.0)])]);
        let mut identity = EditIdentity::default();
        identity.orders.insert(new_id, old_id);
        let changes = diff_invoice_edits(&before, &after, &identity);
        // A price change on the same garment, not an add/remove pair.
        let price = changes.iter().find(|c| c.label == "Price").unwrap();
        assert_eq!(price.before.as_deref(), Some("100.00"));
        assert_eq!(price.after.as_deref(), Some("120.00"));
        assert!(!changes.iter().any(|c| c.label == "Garment"));
    }

    #[test]
    fn removed_and_added_garments_are_recorded() {
        let customer_id = Uuid::new_v4();
        let removed = Uuid::new_v4();
        let added = Uuid::new_v4();
        let before = edit(vec![customer(customer_id, vec![order(removed, 100.0)])]);
        let after = edit(vec![customer(customer_id, vec![order(added, 90.0)])]);
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        assert_eq!(changes.len(), 2);
        assert!(changes
            .iter()
            .any(|c| c.label == "Garment" && c.after.is_none()));
        assert!(changes
            .iter()
            .any(|c| c.label == "Garment" && c.before.is_none()));
    }

    #[test]
    fn measurement_changes_are_recorded() {
        let customer_id = Uuid::new_v4();
        let order_id = Uuid::new_v4();
        let before = edit(vec![customer(customer_id, vec![order(order_id, 100.0)])]);
        let mut after_customer = customer(customer_id, vec![order(order_id, 100.0)]);
        after_customer.measurement =
            serde_json::from_value(json!({"date":"2026-01-01","chest":42.0})).unwrap();
        let after = edit(vec![after_customer]);
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        let chest = changes.iter().find(|c| c.path.ends_with(".chest")).unwrap();
        assert_eq!(chest.before.as_deref(), Some("40"));
        assert_eq!(chest.after.as_deref(), Some("42"));
    }

    #[test]
    fn measurements_compare_at_three_decimals_and_text_as_written() {
        let customer_id = Uuid::new_v4();
        let order_id = Uuid::new_v4();
        let mut before_customer = customer(customer_id, vec![order(order_id, 100.0)]);
        before_customer.measurement =
            serde_json::from_value(json!({"date":"2026-01-01","chest":40.001,"armhole":"22 - 33"}))
                .unwrap();
        let mut after_customer = customer(customer_id, vec![order(order_id, 100.0)]);
        after_customer.measurement =
            serde_json::from_value(json!({"date":"2026-01-01","chest":40.002,"armhole":"22 - 34"}))
                .unwrap();
        let changes = diff_invoice_edits(
            &edit(vec![before_customer]),
            &edit(vec![after_customer]),
            &EditIdentity::default(),
        );
        let chest = changes.iter().find(|c| c.path.ends_with(".chest")).unwrap();
        assert_eq!(chest.before.as_deref(), Some("40.001"));
        assert_eq!(chest.after.as_deref(), Some("40.002"));
        let armhole = changes
            .iter()
            .find(|c| c.path.ends_with(".armhole"))
            .unwrap();
        assert_eq!(armhole.before.as_deref(), Some("22 - 33"));
        assert_eq!(armhole.after.as_deref(), Some("22 - 34"));
    }

    #[test]
    fn each_measurement_block_of_a_customer_is_compared_with_its_own_garments() {
        let customer_id = Uuid::new_v4();
        let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
        let (first_new, second_new) = (Uuid::new_v4(), Uuid::new_v4());
        let block = |order_id: Uuid, chest: f64| {
            let mut block = customer(customer_id, vec![order(order_id, 100.0)]);
            block.measurement =
                serde_json::from_value(json!({"date":"2026-01-01","chest":chest})).unwrap();
            block
        };
        let before = edit(vec![block(first, 40.0), block(second, 44.0)]);
        // Rebuilt in the other order, and only the second block changed.
        let after = edit(vec![block(second_new, 45.0), block(first_new, 40.0)]);
        let mut identity = EditIdentity::default();
        identity.orders.insert(first_new, first);
        identity.orders.insert(second_new, second);
        let changes = diff_invoice_edits(&before, &after, &identity);
        let chests: Vec<_> = changes
            .iter()
            .filter(|c| c.path.ends_with(".chest"))
            .collect();
        assert_eq!(chests.len(), 1);
        assert_eq!(chests[0].before.as_deref(), Some("44"));
        assert_eq!(chests[0].after.as_deref(), Some("45"));
        assert!(!changes.iter().any(|c| c.label == "Garment"));
    }

    #[test]
    fn a_buyer_change_is_recorded_by_name() {
        let mut before = edit(vec![]);
        before.customer_id = Some(Uuid::new_v4());
        before.buyer_name = Some("Ali".into());
        let mut after = edit(vec![]);
        after.customer_id = Some(Uuid::new_v4());
        after.buyer_name = Some("Sara".into());
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        let buyer = changes.iter().find(|c| c.label == "Buyer").unwrap();
        assert_eq!(buyer.before.as_deref(), Some("Ali"));
        assert_eq!(buyer.after.as_deref(), Some("Sara"));
    }

    fn package(id: Uuid, branch: &str) -> InvoiceEditPackage {
        InvoiceEditPackage {
            key: id,
            original_package_id: id,
            package_id: Uuid::new_v4(),
            name: "Eid set".into(),
            price: 30.0,
            thobe_count: 1,
            products: vec![InvoiceEditPackageProduct {
                product_id: Uuid::nil(),
                name: "Cap".into(),
                quantity: 1.0,
                share_total: 30.0,
                family_id: None,
                branch_id: Some(Uuid::new_v4()),
                branch_name: Some(branch.into()),
            }],
            families: vec![],
            min_fabric_price: None,
            max_fabric_price: None,
            kept_material_ids: vec![],
        }
    }

    #[test]
    fn a_kept_package_records_where_its_products_come_off() {
        let (old_id, new_id) = (Uuid::new_v4(), Uuid::new_v4());
        let mut before = edit(vec![]);
        before.packages.push(package(old_id, "Manama"));
        let mut after = edit(vec![]);
        after.packages.push(package(new_id, "Riffa"));
        let mut identity = EditIdentity::default();
        identity.packages.insert(new_id, old_id);
        let changes = diff_invoice_edits(&before, &after, &identity);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].label, "Cap location");
        assert_eq!(changes[0].before.as_deref(), Some("Manama"));
        assert_eq!(changes[0].after.as_deref(), Some("Riffa"));
    }

    #[test]
    fn pieces_split_between_locations_are_a_location_change_only() {
        let id = Uuid::new_v4();
        let mut together = package(id, "Manama");
        together.products[0].quantity = 2.0;
        let mut split = package(id, "Manama");
        split.products.extend(package(id, "Riffa").products);
        let mut before = edit(vec![]);
        before.packages.push(together);
        let mut after = edit(vec![]);
        after.packages.push(split);
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        assert_eq!(changes.len(), 1, "{changes:?}");
        assert_eq!(changes[0].label, "Cap location");
        assert_eq!(changes[0].before.as_deref(), Some("Manama"));
        assert_eq!(changes[0].after.as_deref(), Some("1 × Manama, 1 × Riffa"));
    }

    #[test]
    fn a_swap_between_same_name_products_is_still_recorded() {
        let id = Uuid::new_v4();
        let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
        let holding = |product_id: Uuid| {
            let mut package = package(id, "Manama");
            package.products = vec![InvoiceEditPackageProduct {
                product_id,
                name: "Shemagh".into(),
                quantity: 1.0,
                share_total: 30.0,
                family_id: None,
                branch_id: None,
                branch_name: Some("Manama".into()),
            }];
            package
        };
        let mut before = edit(vec![]);
        before.packages.push(holding(first));
        let mut after = edit(vec![]);
        after.packages.push(holding(second));
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        assert_eq!(changes.len(), 1, "{changes:?}");
        assert_eq!(changes[0].label, "Package contents");
        assert_ne!(changes[0].before, changes[0].after);
        assert!(changes[0]
            .after
            .as_deref()
            .is_some_and(|after| after.contains(&second.to_string())));

        // The same product at the same quantity is no change at all.
        let mut again = edit(vec![]);
        again.packages.push(holding(first));
        assert!(diff_invoice_edits(&before, &again, &EditIdentity::default()).is_empty());
    }

    /// Two identical packages, each with one garment, before and after a
    /// rebuild that gives both packages and both garments new ids.
    fn packaged(swap: bool) -> Vec<FieldChange> {
        let customer_id = Uuid::new_v4();
        let (p1, p2, n1, n2) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let (g1, g2, h1, h2) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let garment = |id: Uuid, package: Uuid| {
            let mut garment = order(id, 15.0);
            garment.package_key = Some(package);
            garment
        };
        let mut before = edit(vec![customer(
            customer_id,
            vec![garment(g1, p1), garment(g2, p2)],
        )]);
        before.packages = vec![package(p1, "Manama"), package(p2, "Manama")];
        let (to_first, to_second) = if swap { (n2, n1) } else { (n1, n2) };
        let mut after = edit(vec![customer(
            customer_id,
            vec![garment(h1, to_first), garment(h2, to_second)],
        )]);
        after.packages = vec![package(n1, "Manama"), package(n2, "Manama")];
        let mut identity = EditIdentity::default();
        identity.orders.insert(h1, g1);
        identity.orders.insert(h2, g2);
        identity.packages.insert(n1, p1);
        identity.packages.insert(n2, p2);
        diff_invoice_edits(&before, &after, &identity)
    }

    #[test]
    fn an_unchanged_rebuilt_package_records_no_membership_change() {
        assert!(packaged(false).is_empty());
    }

    #[test]
    fn garments_swapping_between_identical_packages_are_recorded() {
        let changes = packaged(true);
        let moves: Vec<_> = changes.iter().filter(|c| c.label == "Package").collect();
        assert_eq!(moves.len(), 2);
        assert!(moves
            .iter()
            .any(|c| c.before.as_deref() == Some("Eid set #1")
                && c.after.as_deref() == Some("Eid set #2")));
    }

    fn payment(id: Uuid, amount: f64, method: &str, at: DateTime<Utc>) -> InvoicePayment {
        InvoicePayment {
            id,
            amount,
            payment_type: Some(method.into()),
            paid_at: at,
            order_id: None,
            recorded_by: Some("cashier".into()),
            branch_id: None,
            branch_name: None,
        }
    }

    fn correction(
        payment_id: Uuid,
        before: (f64, &str),
        after: Option<(f64, &str)>,
        paid_at: DateTime<Utc>,
    ) -> super::super::types::PaymentCorrectionRecord {
        super::super::types::PaymentCorrectionRecord {
            id: Uuid::new_v4(),
            payment_id,
            action: if after.is_some() { "edited" } else { "removed" }.into(),
            amount_before: before.0,
            amount_after: after.map(|a| a.0),
            payment_type_before: Some(before.1.into()),
            payment_type_after: after.map(|a| a.1.into()),
            branch_before: None,
            branch_after: None,
            reason: "typo".into(),
            actor: "manager".into(),
            occurred_at: paid_at + chrono::Duration::hours(1),
            paid_at,
            order_id: None,
            recorded_by: Some("cashier".into()),
        }
    }

    fn payment_amounts(entries: &[InvoiceHistoryEntry]) -> Vec<(Uuid, f64, Option<String>)> {
        entries
            .iter()
            .filter_map(|entry| match entry {
                InvoiceHistoryEntry::Payment {
                    id,
                    amount,
                    payment_type,
                    ..
                } => Some((*id, *amount, payment_type.clone())),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_corrected_payment_shows_as_first_taken() {
        let id = Uuid::new_v4();
        let at = Utc::now();
        let entries = payment_entries(
            vec![payment(id, 20.0, "card", at)],
            vec![correction(id, (10.0, "cash"), Some((20.0, "card")), at)],
        );
        assert_eq!(
            payment_amounts(&entries),
            vec![(id, 10.0, Some("cash".into()))]
        );
        assert_eq!(entries.len(), 2);
    }

    #[test]
    fn a_removed_payment_stays_in_the_history_at_its_own_time() {
        let id = Uuid::new_v4();
        let at = Utc::now() - chrono::Duration::days(2);
        let entries = payment_entries(vec![], vec![correction(id, (10.0, "cash"), None, at)]);
        assert_eq!(
            payment_amounts(&entries),
            vec![(id, 10.0, Some("cash".into()))]
        );
        assert_eq!(entries[0].occurred_at(), at);
        assert!(matches!(entries[1], InvoiceHistoryEntry::Correction { .. }));
    }

    #[test]
    fn gift_card_and_redemption_changes_are_recorded() {
        let mut before = edit(vec![]);
        before.gift_cards.push(InvoiceEditGiftCardLine {
            code: "GC-1".into(),
            amount: 50.0,
            bought_for: None,
            recipient_phone: None,
            expires_on: None,
        });
        before.gift_card_redemptions.push(InvoiceEditRedemption {
            code: "GC-2".into(),
            amount: 20.0,
            taxed_at_issue: true,
        });
        let mut after = edit(vec![]);
        after.gift_cards.push(InvoiceEditGiftCardLine {
            code: "GC-1".into(),
            amount: 75.0,
            bought_for: None,
            recipient_phone: None,
            expires_on: None,
        });
        let changes = diff_invoice_edits(&before, &after, &EditIdentity::default());
        assert!(changes.iter().any(|c| c.path == "giftCards[GC-1].amount"));
        assert!(changes
            .iter()
            .any(|c| c.path == "redemptions[GC-2]" && c.after.is_none()));
    }
}
