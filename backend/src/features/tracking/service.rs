use uuid::Uuid;

use crate::{
    error::AppError,
    features::{
        invoices, order_stages,
        orders::{
            self,
            types::{OrderListItem, OrderStageEntry, StageStatus},
        },
    },
    list::ListParams,
    state::AppState,
};

use super::{
    repository,
    types::{InvoiceTracking, Step, TrackedOrder},
};

/// A token is 64 lowercase hex characters (see the migration). Anything else
/// is refused before it reaches the database.
fn well_formed(token: &str) -> bool {
    token.len() == 64
        && token
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn not_found() -> AppError {
    AppError::NotFound("tracking link not found".into())
}

/// Where a garment is on the customer's three-step tracker.
///
/// - **Ready** once the order is marked ready (or collected).
/// - **Stitching** once it reaches the stage staff flagged as the customer
///   milestone: that stage is done or skipped, or it is the current stage
///   (every applicable stage before it is finished). A milestone that doesn't
///   apply to this order (a delivery stage on an order made where it is
///   collected) hands over to the next applicable stage. Stages are
///   staff-edited, so this reads the flag, never a name or a position.
/// - With no milestone set, or one retired before this order reached it, any
///   recorded stage counts, so an order never sits at Booked while staff work
///   on it.
/// - **Booked** otherwise.
pub(crate) fn tracking_step(
    status: &str,
    stages: &[OrderStageEntry],
    milestone: Option<Uuid>,
) -> Step {
    if status == "ready" || status == "collected" {
        return Step::Ready;
    }
    let pending = |entry: &OrderStageEntry| entry.status == StageStatus::Pending.as_str();
    let reached = match milestone.and_then(|id| stages.iter().position(|e| e.stage_id == id)) {
        Some(index) => {
            let target = stages[index..]
                .iter()
                .position(|entry| entry.applicable)
                .map(|offset| index + offset);
            let before = target.unwrap_or(stages.len());
            target.is_some_and(|i| !pending(&stages[i]))
                || stages[..before]
                    .iter()
                    .filter(|entry| entry.applicable)
                    .all(|entry| !pending(entry))
        }
        None => stages.iter().any(|entry| !pending(entry)),
    };
    if reached {
        Step::Stitching
    } else {
        Step::Booked
    }
}

fn tracked(order: &OrderListItem, milestone: Option<Uuid>) -> TrackedOrder {
    let step = tracking_step(&order.status, &order.stages, milestone);
    TrackedOrder {
        order_number: order.order_number,
        garment: order.material.clone(),
        step,
        step_position: step.position(),
        collected: order.status == "collected",
        ready_at: order.ready_at,
    }
}

/// Mints (or returns) the token the invoice message's button links to.
pub async fn token_for_invoice(state: &AppState, invoice_id: Uuid) -> Result<String, AppError> {
    Ok(repository::token_for_invoice(state.db(), invoice_id).await?)
}

pub async fn invoice_tracking(state: &AppState, token: &str) -> Result<InvoiceTracking, AppError> {
    if !well_formed(token) {
        return Err(not_found());
    }
    let invoice = repository::invoice_by_token(state.db(), token)
        .await?
        .ok_or_else(not_found)?;

    // The orders list's own assembly, so the page agrees with the staff
    // tracking sheet (inferred production location, delivery stages, …).
    let params = ListParams::default().scoped_eq("invoiceId", invoice.id.to_string());
    let page = orders::service::list_orders(state, &params).await?;
    let milestone = order_stages::service::customer_milestone(state).await?;

    let mut orders: Vec<TrackedOrder> = page
        .data
        .iter()
        // A cancelled or returned garment is no longer being made.
        .filter(|order| order.outcome == "active")
        .map(|order| tracked(order, milestone))
        .collect();
    orders.sort_by_key(|order| order.order_number);

    Ok(InvoiceTracking {
        invoice_reference: invoices::types::reference(&invoice.kind, invoice.invoice_number),
        invoice_date: invoice.invoice_date,
        target_date: invoice.target_date,
        collection_method: invoice.collection_method,
        pickup_location: invoice.pickup_location,
        orders,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: Uuid, status: &str, applicable: bool) -> OrderStageEntry {
        OrderStageEntry {
            stage_id: id,
            name: String::new(),
            sort_order: 0,
            requires_delivery: !applicable,
            applicable,
            status: status.into(),
            started_at: None,
            completed_at: None,
            location_id: None,
            location: None,
            notes: None,
            assignee_id: None,
            assignee_name: None,
        }
    }

    struct Checklist {
        ids: Vec<Uuid>,
    }

    impl Checklist {
        fn new(n: usize) -> Self {
            Self {
                ids: (0..n).map(|_| Uuid::new_v4()).collect(),
            }
        }
        fn stages(&self, statuses: &[&str]) -> Vec<OrderStageEntry> {
            self.ids
                .iter()
                .zip(statuses)
                .map(|(id, status)| entry(*id, status, true))
                .collect()
        }
    }

    #[test]
    fn a_fresh_order_is_booked() {
        let list = Checklist::new(4);
        let stages = list.stages(&["pending"; 4]);
        assert_eq!(
            tracking_step("pending", &stages, Some(list.ids[2])),
            Step::Booked
        );
        assert_eq!(tracking_step("pending", &stages, None), Step::Booked);
    }

    #[test]
    fn stitching_starts_when_the_milestone_becomes_current() {
        let list = Checklist::new(4);
        let milestone = Some(list.ids[2]);
        let partway = list.stages(&["done", "pending", "pending", "pending"]);
        assert_eq!(tracking_step("pending", &partway, milestone), Step::Booked);
        let current = list.stages(&["done", "skipped", "pending", "pending"]);
        assert_eq!(
            tracking_step("pending", &current, milestone),
            Step::Stitching
        );
        let past = list.stages(&["done", "done", "done", "pending"]);
        assert_eq!(tracking_step("pending", &past, milestone), Step::Stitching);
    }

    #[test]
    fn a_milestone_recorded_out_of_order_counts() {
        let list = Checklist::new(4);
        let stages = list.stages(&["pending", "pending", "skipped", "pending"]);
        assert_eq!(
            tracking_step("pending", &stages, Some(list.ids[2])),
            Step::Stitching
        );
    }

    #[test]
    fn ready_and_collected_orders_are_ready_whatever_the_checklist_says() {
        let list = Checklist::new(3);
        let stages = list.stages(&["pending"; 3]);
        assert_eq!(
            tracking_step("ready", &stages, Some(list.ids[1])),
            Step::Ready
        );
        assert_eq!(tracking_step("collected", &stages, None), Step::Ready);
    }

    #[test]
    fn a_milestone_that_does_not_apply_hands_over_to_the_next_stage() {
        let list = Checklist::new(4);
        let mut stages = list.stages(&["done", "pending", "pending", "pending"]);
        stages[1].applicable = false;
        // The milestone is skipped over: the next applicable stage is current.
        assert_eq!(
            tracking_step("pending", &stages, Some(list.ids[1])),
            Step::Stitching
        );

        // And as the last stage with nothing after it, it is reached once
        // everything before it is finished.
        let mut last = list.stages(&["done", "done", "pending", "pending"]);
        last[3].applicable = false;
        assert_eq!(
            tracking_step("pending", &last, Some(list.ids[3])),
            Step::Booked
        );
        last[2].status = "done".into();
        assert_eq!(
            tracking_step("pending", &last, Some(list.ids[3])),
            Step::Stitching
        );
    }

    #[test]
    fn without_a_milestone_any_recorded_stage_counts() {
        let list = Checklist::new(3);
        let stages = list.stages(&["pending", "done", "pending"]);
        assert_eq!(tracking_step("pending", &stages, None), Step::Stitching);
        // A milestone retired before this order reached it is not on its
        // checklist at all, which reads the same as no milestone.
        assert_eq!(
            tracking_step("pending", &stages, Some(Uuid::new_v4())),
            Step::Stitching
        );
    }

    #[test]
    fn reordering_moves_the_milestone_with_its_stage() {
        let list = Checklist::new(3);
        let mut stages = list.stages(&["done", "pending", "pending"]);
        assert_eq!(
            tracking_step("pending", &stages, Some(list.ids[2])),
            Step::Booked
        );
        // Staff move the milestone stage up to second place.
        stages.swap(1, 2);
        assert_eq!(
            tracking_step("pending", &stages, Some(list.ids[2])),
            Step::Stitching
        );
    }

    #[test]
    fn tokens_must_be_lowercase_hex_of_the_minted_length() {
        assert!(well_formed(&"ab12".repeat(16)));
        assert!(!well_formed(&"AB12".repeat(16)));
        assert!(!well_formed("abc"));
        assert!(!well_formed(&"zz12".repeat(16)));
    }
}
