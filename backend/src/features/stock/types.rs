use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// One row of the stock ledger, joined to the names a person reads.
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct StockMovement {
    pub id: Uuid,
    pub created_at: DateTime<Utc>,
    /// `material` or `product`.
    pub item_kind: String,
    pub item_id: Uuid,
    pub item_name: String,
    pub sku: Option<String>,
    pub family: Option<String>,
    pub unit: Option<String>,
    pub location_id: Uuid,
    pub location: String,
    /// Signed: negative takes stock off.
    pub quantity_change: f64,
    /// The location's quantity of this item right after the change.
    pub balance: f64,
    pub reason: String,
    pub invoice_id: Option<Uuid>,
    /// `INV-12` / `REP-3`, as `invoices::types::reference` formats it.
    pub invoice_reference: Option<String>,
    pub invoice_item_id: Option<Uuid>,
    pub order_id: Option<Uuid>,
    pub return_line_id: Option<Uuid>,
    pub transfer_id: Option<Uuid>,
    pub stocktake_id: Option<Uuid>,
    pub actor_id: Option<String>,
    pub actor_name: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    Material,
    Product,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetQuery {
    pub location_id: Uuid,
}

/// One item on a stocktake sheet: what the system thinks is at the location.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StocktakeSheetRow {
    pub item_kind: String,
    pub item_id: Uuid,
    pub name: String,
    pub sku: Option<String>,
    pub family: Option<String>,
    pub unit: Option<String>,
    pub system_quantity: f64,
    pub reorder_level: Option<f64>,
    /// Whether a stock row exists for this item at the location. Items with
    /// none are listed so a count can find stock the system never recorded.
    pub stocked: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StocktakeLineInput {
    pub item_kind: ItemKind,
    pub item_id: Uuid,
    /// The system quantity the sheet showed when it was counted. A different
    /// live quantity means stock moved since, and the count is refused.
    pub expected_quantity: f64,
    pub counted_quantity: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmStocktakeInput {
    pub location_id: Uuid,
    #[serde(default)]
    pub note: Option<String>,
    pub lines: Vec<StocktakeLineInput>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmedStocktake {
    pub id: Uuid,
    pub counted_lines: i32,
    pub adjusted_lines: i32,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderLevelInput {
    pub location_id: Uuid,
    /// `None` clears the level: the item is never low there.
    pub reorder_level: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetReorderLevelsInput {
    pub levels: Vec<ReorderLevelInput>,
}
