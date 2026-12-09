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
    /// Set at confirm: the movements after the count, and the change applied.
    pub movements_after: Option<f64>,
    pub adjustment: Option<f64>,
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
