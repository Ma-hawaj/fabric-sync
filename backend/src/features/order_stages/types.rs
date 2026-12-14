use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct OrderStage {
    pub id: Uuid,
    pub name: String,
    /// Position in the checklist. Staff reorder the list by editing this, so
    /// values are not required to be contiguous — only the relative order
    /// matters.
    pub sort_order: i32,
    /// A stage that only applies when the garment changes location. On an order
    /// produced where the customer collects, it is reported as not applicable
    /// rather than left as an unfinished step.
    pub requires_delivery: bool,
    pub is_active: bool,
    /// The stage from which the customer tracking page shows an order as
    /// "Stitching". At most one stage carries it (a partial unique index);
    /// setting it on one stage clears it on the others.
    pub customer_milestone: bool,
    /// Zitadel subjects of the people who may be assigned to this stage. Only
    /// ids are stored — names and avatars come from the user directory. An
    /// empty list means nobody can be assigned to the stage yet. Edited per
    /// person from the Users page (`PUT /users/:id/stages`).
    #[sqlx(json)]
    pub worker_ids: Vec<String>,
}

/// The stored columns of a stage, as the write queries return them. The
/// response re-reads the stage through the list spec so `worker_ids` comes
/// from the same aggregate the list uses, so only `id`/`name` are read.
#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct OrderStageRecord {
    pub id: Uuid,
    pub name: String,
    pub sort_order: i32,
    pub requires_delivery: bool,
    pub is_active: bool,
    pub customer_milestone: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOrderStageInput {
    pub name: String,
    pub sort_order: i32,
    #[serde(default)]
    pub requires_delivery: bool,
    #[serde(default)]
    pub customer_milestone: bool,
}

/// Every field is optional so the same endpoint serves the edit form (which
/// sends all of them) and the list page's activate/deactivate action (which
/// sends only `isActive`).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateOrderStageInput {
    pub name: Option<String>,
    pub sort_order: Option<i32>,
    pub requires_delivery: Option<bool>,
    pub is_active: Option<bool>,
    pub customer_milestone: Option<bool>,
}
