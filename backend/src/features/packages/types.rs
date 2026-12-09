use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageProduct {
    pub product_id: Uuid,
    pub name: String,
    pub quantity: f64,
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
    pub product_id: Uuid,
    pub quantity: f64,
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
