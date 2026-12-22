use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageProduct {
    /// The item's own id: what a sale names a choice by.
    pub id: Uuid,
    /// The exact product, or `None` for an "any variant of" item or a choice.
    pub product_id: Option<Uuid>,
    /// The family whose variant is chosen at the sale, for an "any variant
    /// of" item.
    #[serde(default)]
    pub family_id: Option<Uuid>,
    /// The options of a choice between products and families; empty for the
    /// other two kinds.
    #[serde(default)]
    pub options: Vec<PackageOption>,
    /// The product's name, the family's, or a choice's "Ghutra or Shemagh
    /// (any size)".
    pub name: String,
    pub quantity: f64,
    /// The product's effective price, or the family's. A choice has none.
    pub unit_price: Option<f64>,
    /// The products still sold that the sale can pick from: the family's
    /// variants, or everything a choice's options cover.
    #[serde(default)]
    pub variants: Vec<PackageVariant>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageOption {
    pub product_id: Option<Uuid>,
    pub family_id: Option<Uuid>,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageVariant {
    pub product_id: Uuid,
    pub name: String,
    pub unit_price: f64,
}

/// Which fabrics a package thobe may use, by their normal price. Both ends are
/// inclusive, and an open end (both: any fabric) is `None`.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FabricPriceRange {
    pub min: Option<f64>,
    pub max: Option<f64>,
}

impl FabricPriceRange {
    /// A fabric with no configured price only qualifies when any fabric does.
    pub fn allows(&self, normal_price: Option<f64>) -> bool {
        if self.min.is_none() && self.max.is_none() {
            return true;
        }
        normal_price.is_some_and(|price| {
            self.min.is_none_or(|min| price >= min) && self.max.is_none_or(|max| price <= max)
        })
    }
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub id: Uuid,
    pub name: String,
    pub price: f64,
    pub thobe_count: i32,
    pub is_active: bool,
    #[sqlx(json)]
    pub products: Vec<PackageProduct>,
    pub min_fabric_price: Option<f64>,
    pub max_fabric_price: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageProductInput {
    /// Exactly one of `productId`, `familyId` and `options`.
    #[serde(default)]
    pub product_id: Option<Uuid>,
    #[serde(default)]
    pub family_id: Option<Uuid>,
    /// A choice between at least two products or families.
    #[serde(default)]
    pub options: Vec<PackageOptionInput>,
    pub quantity: f64,
}

/// Exactly one of `productId` and `familyId`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageOptionInput {
    #[serde(default)]
    pub product_id: Option<Uuid>,
    #[serde(default)]
    pub family_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePackageInput {
    pub name: String,
    pub price: f64,
    #[serde(default)]
    pub thobe_count: i32,
    #[serde(default)]
    pub products: Vec<PackageProductInput>,
    #[serde(default)]
    pub fabric_price: FabricPriceRange,
}

/// Every field is optional so the same endpoint serves the edit form and the
/// list page's deactivate action. A given list replaces the stored one.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePackageInput {
    pub name: Option<String>,
    pub price: Option<f64>,
    pub thobe_count: Option<i32>,
    pub is_active: Option<bool>,
    pub products: Option<Vec<PackageProductInput>>,
    /// Replaces both ends when given; omitted keeps the stored range.
    pub fabric_price: Option<FabricPriceRange>,
}
