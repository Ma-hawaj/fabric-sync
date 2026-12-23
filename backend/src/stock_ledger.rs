//! Attribution for the stock movement ledger.
//!
//! `stock_movements` is written by a trigger on `material_stock` and
//! `product_stock` (the table is in `migrations/0001_core_schema.sql`, the trigger in
//! `migrations/0003_readiness_and_revisions.sql`), so every change to a
//! quantity is recorded whichever code path made it. What the trigger cannot
//! see is *why*: this module hands it that, as a JSON object in the
//! transaction-local setting `fabric_sync.stock_context`.
//!
//! Every repository function that writes a stock quantity takes a
//! `&StockContext` and calls [`attribute`] immediately before its statement,
//! so attribution is part of the function's signature rather than something
//! a caller can forget. The setting is transaction-local (`set_config(..,
//! true)`), which is what makes it safe on a pooled connection: it is gone at
//! commit or rollback.
use serde::Serialize;
use uuid::Uuid;

use crate::auth::AuthenticatedUser;

/// Why a stock quantity changed. `Transfer` is stored as `transfer_out` or
/// `transfer_in`, decided by the trigger from the sign of the change. The
/// table also allows `opening` (seeds and imports,
/// all written from SQL) and `other` (a change made with no context set).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Receipt,
    Sale,
    SaleEdit,
    Return,
    Cancellation,
    Transfer,
    Adjustment,
    /// A confirmed stocktake applying its counts.
    Stocktake,
}

/// The staff member behind a change: their Zitadel subject, plus a display
/// name when the token carried one.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Actor {
    pub id: Option<String>,
    pub name: Option<String>,
}

impl Actor {
    /// No known staff member; a `'static` value tests can borrow freely.
    #[cfg(test)]
    pub const NONE: Actor = Actor {
        id: None,
        name: None,
    };

    pub fn from_user(user: &AuthenticatedUser) -> Self {
        Self {
            id: user.subject().map(ToOwned::to_owned),
            name: user.name().map(ToOwned::to_owned),
        }
    }

    pub fn id(&self) -> Option<&str> {
        self.id.as_deref()
    }
}

/// Existing services take the acting subject as a `&str`; this keeps those
/// call sites (and their tests) working while handlers pass a full `Actor`.
impl From<&str> for Actor {
    fn from(subject: &str) -> Self {
        Self {
            id: Some(subject.to_owned()),
            name: None,
        }
    }
}

impl From<&Actor> for Actor {
    fn from(actor: &Actor) -> Self {
        actor.clone()
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct StockContext {
    reason: Reason,
    #[serde(skip_serializing_if = "Option::is_none")]
    invoice_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    invoice_item_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    order_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    return_line_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transfer_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stocktake_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actor_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actor_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

impl StockContext {
    pub fn new(reason: Reason, actor: &Actor) -> Self {
        Self {
            reason,
            invoice_id: None,
            invoice_item_id: None,
            order_id: None,
            return_line_id: None,
            transfer_id: None,
            stocktake_id: None,
            actor_id: actor.id.clone(),
            actor_name: actor.name.clone(),
            note: None,
        }
    }

    pub fn invoice(mut self, id: Uuid) -> Self {
        self.invoice_id = Some(id);
        self
    }

    pub fn invoice_item(mut self, id: Uuid) -> Self {
        self.invoice_item_id = Some(id);
        self
    }

    pub fn order(mut self, id: Uuid) -> Self {
        self.order_id = Some(id);
        self
    }

    pub fn return_line(mut self, id: Uuid) -> Self {
        self.return_line_id = Some(id);
        self
    }

    pub fn transfer(mut self, id: Uuid) -> Self {
        self.transfer_id = Some(id);
        self
    }

    pub fn stocktake(mut self, id: Uuid) -> Self {
        self.stocktake_id = Some(id);
        self
    }

    pub fn note(mut self, note: Option<&str>) -> Self {
        self.note = note
            .map(str::trim)
            .filter(|note| !note.is_empty())
            .map(ToOwned::to_owned);
        self
    }
}

/// Tells the ledger trigger who and what the next stock write in this
/// transaction is for. Call it right before each write: the setting lasts
/// for the rest of the transaction, so a later write that skipped it would
/// inherit this one's attribution.
pub async fn attribute(
    tx: &mut sqlx::PgTransaction<'_>,
    context: &StockContext,
) -> Result<(), sqlx::Error> {
    let payload = serde_json::to_string(context).expect("stock context serializes");
    sqlx::query_scalar!(
        "SELECT set_config('fabric_sync.stock_context', $1, true)",
        payload
    )
    .fetch_one(&mut **tx)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_serializes_only_what_is_set() {
        let actor = Actor {
            id: Some("user-1".into()),
            name: Some("Ali".into()),
        };
        let id = Uuid::nil();
        let context = StockContext::new(Reason::SaleEdit, &actor)
            .invoice(id)
            .note(Some("  "));
        let value = serde_json::to_value(&context).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "reason": "sale_edit",
                "invoice_id": id,
                "actor_id": "user-1",
                "actor_name": "Ali",
            })
        );
    }

    #[test]
    fn a_stocktake_context_carries_its_stocktake() {
        let id = Uuid::nil();
        let value = serde_json::to_value(
            StockContext::new(Reason::Stocktake, &Actor::default()).stocktake(id),
        )
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({ "reason": "stocktake", "stocktake_id": id })
        );
    }

    #[test]
    fn a_bare_subject_is_an_actor_without_a_name() {
        let actor = Actor::from("staff");
        assert_eq!(actor.id(), Some("staff"));
        assert_eq!(actor.name, None);
    }
}
