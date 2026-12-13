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
    /// The confirmed stocktake behind a `stocktake` movement.
    pub stocktake_id: Option<Uuid>,
    pub actor_id: Option<String>,
    pub actor_name: Option<String>,
    pub note: Option<String>,
}

/// `?item=<id>`: one material's or product's history. Kept apart from the
/// table's `filters` so it is ANDed with them even when the client joins its
/// own filters with "any rule".
#[derive(Clone, Debug, Default, Deserialize)]
pub struct MovementScope {
    pub item: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    Material,
    Product,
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
