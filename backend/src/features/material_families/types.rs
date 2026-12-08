use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::features::materials::types::{PriceInput, StockEntryInput};

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct MaterialFamily {
    pub id: Uuid,
    pub name: String,
    /// The price every colour in the family sells at unless it has its own.
    /// `None` only on a family migrated from colours that had no price.
    pub junior_price: Option<f64>,
    pub normal_price: Option<f64>,
    pub large_price: Option<f64>,
    /// How many colours belong to the family.
    pub colour_count: i64,
    /// How many of those colours carry their own price instead.
    pub override_count: i64,
    /// Stock of every colour in the family, across every location.
    pub total_quantity: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMaterialFamilyInput {
    pub name: String,
    /// Required: a new family exists to carry a price.
    #[serde(flatten)]
    pub prices: PriceInput,
    /// Colours created with the family, in the same transaction. Each follows
    /// the family's price unless it sends its own.
    #[serde(default)]
    pub colours: Vec<NewColourInput>,
}

/// A colour created together with its family — a material without
/// `familyId`, since the family doesn't exist until the same request.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewColourInput {
    pub name: String,
    pub sku: Option<String>,
    pub unit: String,
    /// The colour's own price; omitted follows the family.
    #[serde(flatten)]
    pub prices: PriceInput,
    #[serde(default)]
    pub entries: Vec<StockEntryInput>,
}

/// Every field is optional so one endpoint renames, reprices, or both.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMaterialFamilyInput {
    pub name: Option<String>,
    /// Omitted leaves the family's price as it is.
    #[serde(flatten)]
    pub prices: PriceInput,
    /// Also drop every colour's own price, so the whole family sells at the
    /// family price. Off by default: an override is kept unless asked.
    #[serde(default)]
    pub reset_overrides: bool,
}
