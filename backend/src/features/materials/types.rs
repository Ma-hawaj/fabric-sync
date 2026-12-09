use serde::{Deserialize, Serialize};
use uuid::Uuid;

// Built explicitly with `json_build_object` in repository.rs (rather than
// `to_jsonb` over a whole row), so the JSON keys are already camelCase and
// this can use a single symmetric rename_all, unlike Measurement.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialLocationStock {
    pub location_id: Uuid,
    pub location: String,
    pub quantity: f64,
    /// At or below this the colour is low here; `None` means no level. Not
    /// set on a family row's per-location totals.
    #[serde(default)]
    pub reorder_level: Option<f64>,
    #[serde(default)]
    pub low_stock: bool,
    pub is_active: bool,
    pub holds_stock: bool,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Material {
    pub id: Uuid,
    pub name: String,
    pub sku: Option<String>,
    pub unit: String,
    /// The fabric family this colour belongs to ("Zabrjad 1" and "Zabrjad 2"
    /// are both family "Zabrjad"); `None` for an ungrouped material.
    pub family_id: Option<Uuid>,
    /// The family's name, joined in for display and filtering.
    pub family: Option<String>,
    /// Effective prices: the colour's own price when it has one, otherwise
    /// its family's. `None` when neither is configured.
    pub junior_price: Option<f64>,
    pub normal_price: Option<f64>,
    pub large_price: Option<f64>,
    /// True when a family colour carries its own price instead of following
    /// the family's. Always false for an ungrouped material, whose prices are
    /// its own by definition.
    pub price_overridden: bool,
    /// At or below its reorder level at any location.
    pub low_stock: bool,
    #[sqlx(json)]
    pub locations: Vec<MaterialLocationStock>,
}

/// One row of the grouped inventory table: a fabric family (its colours
/// nested under it) or a material that belongs to no family.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct MaterialGroup {
    pub id: Uuid,
    /// `family` or `material`.
    pub kind: String,
    pub name: String,
    /// A material's SKU; `None` on a family.
    pub sku: Option<String>,
    /// A family's unit only when all its colours share one.
    pub unit: Option<String>,
    /// The family's own id on a family row; `None` on a material row.
    pub family_id: Option<Uuid>,
    /// A family's price, or an ungrouped material's own.
    pub junior_price: Option<f64>,
    pub normal_price: Option<f64>,
    pub large_price: Option<f64>,
    pub colour_count: i64,
    pub override_count: i64,
    /// Stock across every colour (or the material), at every location.
    pub total_quantity: f64,
    /// How many of the group's colours (1 or 0 for a material row) are at or
    /// below a reorder level somewhere, and whether any is.
    pub low_stock_count: i64,
    pub low_stock: bool,
    /// Per location, summed across the family's colours.
    #[sqlx(json)]
    pub locations: Vec<MaterialLocationStock>,
    /// The family's colours, filled in after paging; empty on a material row.
    #[sqlx(skip)]
    pub colours: Vec<Material>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockEntryInput {
    pub location_id: Uuid,
    pub quantity: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMaterialInput {
    pub name: String,
    pub sku: Option<String>,
    pub unit: String,
    /// The family this colour joins; absent creates an ungrouped material.
    pub family_id: Option<Uuid>,
    /// The colour's own prices. Optional when `family_id` is set — omitted,
    /// the colour follows its family's price — and required otherwise.
    #[serde(flatten)]
    pub prices: PriceInput,
    #[serde(default)]
    pub entries: Vec<StockEntryInput>,
}

/// Three optional tier prices as they arrive on the wire. All three or none:
/// `service::prices_from_input` turns this into an `Option<MaterialPrices>`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceInput {
    pub junior_price: Option<f64>,
    pub normal_price: Option<f64>,
    pub large_price: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialPrices {
    pub junior_price: f64,
    pub normal_price: f64,
    pub large_price: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddStockInput {
    pub entries: Vec<StockEntryInput>,
    /// Recorded on each stock movement this request writes.
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMaterialInput {
    pub name: String,
    pub sku: Option<String>,
    pub unit: String,
    pub family_id: Option<Uuid>,
    /// `None` clears a family colour's override so it follows the family
    /// again; an ungrouped material must always send prices.
    #[serde(flatten)]
    pub prices: PriceInput,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferStockInput {
    pub from_location_id: Uuid,
    pub to_location_id: Uuid,
    pub quantity: f64,
    /// Recorded on both legs of the transfer in the stock ledger.
    #[serde(default)]
    pub note: Option<String>,
}
