use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// A stocktake with its progress. `sheet_items` is how many items the sheet
/// lists (every material plus the products on it — see `repository`);
/// `counted_items` how many of them have a saved count, and `variance_items`
/// how many of those differ from what the system held when they were counted.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Stocktake {
    pub id: Uuid,
    pub location_id: Uuid,
    pub location: String,
    /// `open`, `confirmed` or `abandoned`.
    pub status: String,
    pub note: Option<String>,
    pub started_at: DateTime<Utc>,
    pub started_by_id: Option<String>,
    pub started_by_name: Option<String>,
    pub closed_at: Option<DateTime<Utc>>,
    pub closed_by_id: Option<String>,
    pub closed_by_name: Option<String>,
    pub sheet_items: i64,
    pub counted_items: i64,
    pub variance_items: i64,
    /// Set at confirm: how many counted lines changed stock.
    pub adjusted_lines: Option<i32>,
}

/// One item on a stocktake's sheet, counted or not.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SheetRow {
    pub stocktake_id: Uuid,
    /// `material` or `product`.
    pub item_kind: String,
    pub item_id: Uuid,
    pub name: String,
    pub sku: Option<String>,
    pub family: Option<String>,
    pub unit: Option<String>,
    /// What the system holds at the location now.
    pub system_quantity: f64,
    /// Whether the item has a stock row at the location at all.
    pub stocked: bool,
    pub counted_quantity: Option<f64>,
    /// What the system held when the item was counted.
    pub system_at_count: Option<f64>,
    /// `counted_quantity - system_at_count`.
    pub variance: Option<f64>,
    /// `uncounted`, `match`, `over` or `short`.
    pub count_status: String,
    pub counted_at: Option<DateTime<Utc>>,
    pub counted_by_name: Option<String>,
    /// Net stock movement of the item at the location since it was counted:
    /// live while the stocktake is open, as applied once it is confirmed.
    pub movements_after: Option<f64>,
    /// Stock moved since the count, so confirm won't set it to the count itself.
    pub moved_since_count: bool,
    /// What confirm sets the stock to: the count plus `movements_after`.
    pub expected_quantity: Option<f64>,
    /// Set at confirm: the change applied.
    pub adjustment: Option<f64>,
    /// Bumped by every save or clear of this item's count (one sequence for
    /// all), so a client can order what it reads against what it saved.
    /// `None` until the item is first counted.
    pub line_version: Option<i64>,
}

/// What clearing a count answers: the version the clear took.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearedCount {
    pub line_version: i64,
}

/// What confirming would do right now, so staff see it before they confirm.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StocktakePreview {
    pub counted_items: i64,
    /// Items on the sheet with no saved count, which confirm leaves alone.
    pub uncounted_items: i64,
    /// Counted items whose stock confirm would change.
    pub changing_items: i64,
    /// Counted items whose stock moved after they were counted, so they are
    /// set to the count adjusted by those movements rather than the count.
    pub moved_items: i64,
    /// Items that must be recounted before confirm will go through.
    pub below_zero_items: i64,
    pub too_large_items: i64,
    /// The first few of those, by name.
    pub recount_items: Vec<String>,
    /// Sum of the changes confirm would make, per kind.
    pub material_change: f64,
    pub product_change: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    Material,
    Product,
}

impl ItemKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Material => "material",
            Self::Product => "product",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartStocktakeInput {
    pub location_id: Uuid,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCountInput {
    pub item_kind: ItemKind,
    pub item_id: Uuid,
    pub counted_quantity: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseStocktakeInput {
    /// Replaces the stocktake's note when given; it is also the note on every
    /// movement a confirm writes.
    #[serde(default)]
    pub note: Option<String>,
}
