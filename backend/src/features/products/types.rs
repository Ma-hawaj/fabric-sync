use serde::{Deserialize, Serialize};
use uuid::Uuid;

// Built explicitly with `json_build_object` in repository.rs, so the JSON keys
// are already camelCase and a single symmetric rename_all works.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductLocationStock {
    pub location_id: Uuid,
    pub location: String,
    pub quantity: f64,
    /// At or below this the product is low here; `None` means no level.
    #[serde(default)]
    pub reorder_level: Option<f64>,
    #[serde(default)]
    pub low_stock: bool,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    pub id: Uuid,
    pub name: String,
    pub sku: Option<String>,
    /// Unlike a material, a product sells at a list price — the invoice form
    /// prefills a line from it rather than making staff type one in. For a
    /// family variant this is the effective price: its own, else the family's.
    pub unit_price: f64,
    /// The family this product is a size/colour of, if any.
    pub family_id: Option<Uuid>,
    pub family_name: Option<String>,
    /// The variant carries its own price instead of following its family's.
    /// Always true for a product outside any family.
    pub price_overridden: bool,
    pub is_active: bool,
    /// At or below its reorder level at any location.
    pub low_stock: bool,
    #[sqlx(json)]
    pub locations: Vec<ProductLocationStock>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockEntryInput {
    pub location_id: Uuid,
    pub quantity: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProductInput {
    pub name: String,
    pub sku: Option<String>,
    /// Makes the product a variant of this family.
    #[serde(default)]
    pub family_id: Option<Uuid>,
    /// The product's own price. Omitted, a variant follows its family's price
    /// and an ungrouped product is priced at zero.
    #[serde(default)]
    pub unit_price: Option<f64>,
    #[serde(default)]
    pub entries: Vec<StockEntryInput>,
}

/// Every field is optional so the same endpoint serves the edit form (which
/// sends all of them) and the list page's deactivate action (which sends only
/// `isActive`).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProductInput {
    pub name: Option<String>,
    pub sku: Option<String>,
    pub unit_price: Option<f64>,
    pub is_active: Option<bool>,
    /// Moves the product into this family.
    #[serde(default)]
    pub family_id: Option<Uuid>,
    /// Takes the product out of its family; it then needs a price of its own
    /// (`unitPrice`, or the one it already has).
    #[serde(default)]
    pub remove_from_family: bool,
    /// Drops the variant's own price so it follows its family's again.
    #[serde(default)]
    pub follow_family_price: bool,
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
pub struct TransferStockInput {
    pub from_location_id: Uuid,
    pub to_location_id: Uuid,
    pub quantity: f64,
    /// Recorded on both legs of the transfer in the stock ledger.
    #[serde(default)]
    pub note: Option<String>,
}

/// One row of the grouped products table: a product family (its price,
/// variant counts and stock summed across its variants) or a product outside
/// any family. A family's variants are filled in after paging.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ProductGroup {
    pub id: Uuid,
    /// `family` or `product`.
    pub kind: String,
    pub name: String,
    /// A product's SKU; `None` on a family.
    pub sku: Option<String>,
    /// The family's own id on a family row; `None` on a product row.
    pub family_id: Option<Uuid>,
    /// A family's price, or an ungrouped product's own.
    pub unit_price: f64,
    pub variant_count: i64,
    pub override_count: i64,
    /// A product's status; a family is active while any variant is (or it
    /// has none yet).
    pub is_active: bool,
    pub total_quantity: f64,
    /// How many of the group's products are at or below a reorder level
    /// somewhere, and whether any is.
    pub low_stock_count: i64,
    pub low_stock: bool,
    /// Per location, summed across a family's variants.
    #[sqlx(json)]
    pub locations: Vec<ProductLocationStock>,
    #[sqlx(skip)]
    pub variants: Vec<Product>,
}
