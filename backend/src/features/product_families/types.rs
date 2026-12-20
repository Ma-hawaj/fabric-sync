use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::features::products::types::StockEntryInput;

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ProductFamily {
    pub id: Uuid,
    pub name: String,
    /// The price every variant sells at unless it has its own.
    pub unit_price: f64,
    /// How many variants belong to the family, retired ones included.
    pub variant_count: i64,
    /// How many of those carry their own price instead.
    pub override_count: i64,
    /// How many variants are still sold, so a package picker can skip an
    /// empty family.
    pub active_variant_count: i64,
    /// Stock of every variant, across every location.
    pub total_quantity: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProductFamilyInput {
    pub name: String,
    pub unit_price: f64,
    /// Variants created with the family, in the same transaction.
    #[serde(default)]
    pub variants: Vec<NewVariantInput>,
}

/// A variant created together with its family.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewVariantInput {
    pub name: String,
    pub sku: Option<String>,
    /// The variant's own price; omitted follows the family.
    #[serde(default)]
    pub unit_price: Option<f64>,
    #[serde(default)]
    pub entries: Vec<StockEntryInput>,
}

/// Every field is optional so one endpoint renames, reprices, or both.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProductFamilyInput {
    pub name: Option<String>,
    pub unit_price: Option<f64>,
    /// Also drop every variant's own price, so the whole family sells at the
    /// family price.
    #[serde(default)]
    pub reset_overrides: bool,
}
