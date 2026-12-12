//! Renders a repair as a self-contained HTML slip.
//!
//! The same reasoning as the invoice/order documents: HTML rather than PDF
//! because Arabic needs a real text shaper and the browser already is one.
//! Nothing in the page is fetched at render time: styles are inline and the
//! logo (if any) is a `data:` URI.

use minijinja::{context, Environment};
use serde::Serialize;

use crate::{
    config::InvoiceBranding,
    document::{format_datetime, format_measurement, format_pair},
    error::AppError,
    features::customers::types::Measurement,
    state::AppState,
};

use super::{repository, service};

/// The copy of the template compiled into the binary, used unless
/// `INVOICE_TEMPLATE_DIR` points somewhere else (all documents live in the
/// same templates directory).
const DEFAULT_TEMPLATE: &str = include_str!("../../../templates/repair.html");

const TEMPLATE_NAME: &str = "repair.html";

/// One changed measurement on the slip: the field key, its display label, and
/// the before/after values as display strings (`"—"` when unset).
#[derive(Serialize)]
struct MeasurementChange {
    field: &'static str,
    label: &'static str,
    before: String,
    after: String,
}

fn display_number(value: Option<f64>) -> String {
    match value {
        Some(value) => format_measurement(value),
        None => "—".to_string(),
    }
}

fn display_text(value: &Option<String>) -> String {
    match value.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        Some(value) => value.to_string(),
        None => "—".to_string(),
    }
}

fn raw_number(value: Option<f64>) -> String {
    match value {
        Some(value) => format!("{value:.3}"),
        None => String::new(),
    }
}

fn raw_text(value: &Option<String>) -> String {
    value
        .as_deref()
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

/// The measurement fix as a before→after diff. Only fields that changed are
/// listed, so the slip reads as "what the repair fixed" rather than a full
/// re-measurement. `None` (no fix recorded) yields an empty list and the
/// template prints "no measurement changes" instead.
fn measurement_changes(
    before: &Measurement,
    after: Option<&Measurement>,
) -> Vec<MeasurementChange> {
    let Some(after) = after else {
        return Vec::new();
    };

    let numbers = [
        (
            "frontHeight",
            "Front Height",
            before.front_height,
            after.front_height,
        ),
        (
            "backHeight",
            "Back Height",
            before.back_height,
            after.back_height,
        ),
        ("shoulder", "Shoulder", before.shoulder, after.shoulder),
        (
            "shoulderDown",
            "Shoulder Down",
            before.shoulder_down,
            after.shoulder_down,
        ),
        ("chest", "Chest", before.chest, after.chest),
        ("chestUp", "Chest (Upper)", before.chest_up, after.chest_up),
        ("waist", "Waist", before.waist, after.waist),
        ("hip", "Hip", before.hip, after.hip),
        ("neckSize", "Neck Size", before.neck_size, after.neck_size),
        ("openHand", "Open Hand", before.open_hand, after.open_hand),
        (
            "cuffWidth",
            "Cuff Width",
            before.cuff_width,
            after.cuff_width,
        ),
        ("cuffSize", "Cuff Size", before.cuff_size, after.cuff_size),
        (
            "neckWidth",
            "Neck Width",
            before.neck_width,
            after.neck_width,
        ),
        ("foWidth", "FO Width", before.fo_width, after.fo_width),
        ("fo", "Fo", before.fo, after.fo),
        ("bottom", "Bottom", before.bottom, after.bottom),
        (
            "bottomFold",
            "Bottom Fold",
            before.bottom_fold,
            after.bottom_fold,
        ),
        ("fullBody", "Full Body", before.full_body, after.full_body),
        (
            "sleeveHalf",
            "Sleeve Half",
            before.sleeve_half,
            after.sleeve_half,
        ),
        ("openFold", "Open Fold", before.open_fold, after.open_fold),
        (
            "frontPocketLength",
            "Front Pocket Length",
            before.front_pocket_length,
            after.front_pocket_length,
        ),
        (
            "sidePocket",
            "Side Pocket",
            before.side_pocket,
            after.side_pocket,
        ),
    ];

    let mut changes = Vec::new();
    for (field, label, before_value, after_value) in numbers {
        if raw_number(before_value) != raw_number(after_value) {
            changes.push(MeasurementChange {
                field,
                label,
                before: display_number(before_value),
                after: display_number(after_value),
            });
        }
    }

    // Armhole and sleeve length can each be two numbers ("22-33"), so they are
    // compared and printed as the pair: a change to either number lists the
    // whole value once.
    let pairs = [
        (
            "sleeveLength",
            "Sleeve Length",
            format_pair(before.sleeve_length, before.sleeve_length_second),
            format_pair(after.sleeve_length, after.sleeve_length_second),
        ),
        (
            "armhole",
            "Armhole",
            format_pair(before.armhole, before.armhole_second),
            format_pair(after.armhole, after.armhole_second),
        ),
    ];
    for (field, label, pair_before, pair_after) in pairs {
        if pair_before != pair_after {
            changes.push(MeasurementChange {
                field,
                label,
                before: display_text(&pair_before),
                after: display_text(&pair_after),
            });
        }
    }

    let texts: [(&'static str, &'static str, &Option<String>, &Option<String>); 3] = [
        (
            "frontPocketLengthByWidth",
            "Front Pocket L×W",
            &before.front_pocket_length_by_width,
            &after.front_pocket_length_by_width,
        ),
        (
            "sidePocketLengthByWidth",
            "Side Pocket L×W",
            &before.side_pocket_length_by_width,
            &after.side_pocket_length_by_width,
        ),
        (
            "mobilePocketLengthByWidth",
            "Mobile Pocket L×W",
            &before.mobile_pocket_length_by_width,
            &after.mobile_pocket_length_by_width,
        ),
    ];

    for (field, label, before_value, after_value) in texts {
        if raw_text(before_value) != raw_text(after_value) {
            changes.push(MeasurementChange {
                field,
                label,
                before: display_text(before_value),
                after: display_text(after_value),
            });
        }
    }

    changes
}

fn environment(branding: &InvoiceBranding) -> Result<Environment<'static>, AppError> {
    crate::document::template_environment(branding, TEMPLATE_NAME, DEFAULT_TEMPLATE)
}

pub async fn render_repair_document(
    state: &AppState,
    order_id: uuid::Uuid,
    repair_id: uuid::Uuid,
) -> Result<String, AppError> {
    if !repository::repair_belongs_to_order(state, repair_id, order_id).await? {
        return Err(AppError::NotFound(format!(
            "repair {repair_id} not found on order {order_id}"
        )));
    }

    let detail = service::get_order(state, order_id).await?;
    let repair = detail
        .order
        .repairs
        .iter()
        .find(|repair| repair.id == repair_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("repair {repair_id} not found")))?;

    let fixed = match repair.fixed_measurement_id {
        Some(id) => crate::features::customers::repository::get_measurement(state, id).await?,
        None => None,
    };

    let branding = state.invoice_branding();
    let timezone = state.timezone()?;
    let env = environment(branding)?;
    let template = env.get_template(TEMPLATE_NAME)?;

    Ok(template.render(context! {
        repair => minijinja::Value::from_serialize(&repair),
        order => minijinja::Value::from_serialize(&detail),
        company => minijinja::Value::from_serialize(branding),
        reported_on => repair.reported_on.to_string(),
        completed_at => repair
            .completed_at
            .as_ref()
            .map(|value| format_datetime(value, timezone)),
        received_at => repair
            .received_at
            .as_ref()
            .map(|value| format_datetime(value, timezone)),
        measurement_changes => minijinja::Value::from_serialize(&measurement_changes(&detail.measurement, fixed.as_ref())),
        has_fix => fixed.is_some(),
    })?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;
    use uuid::Uuid;

    fn measurement(chest: Option<f64>, waist: Option<f64>) -> Measurement {
        Measurement {
            id: Uuid::nil(),
            customer_id: Uuid::nil(),
            readable_id: "C-23-001".into(),
            date: NaiveDate::from_ymd_opt(2026, 7, 1).unwrap(),
            r#type: Some("body".to_string()),
            fit: Some("medium".to_string()),
            front_height: None,
            back_height: None,
            chest,
            waist,
            hip: None,
            shoulder: None,
            shoulder_down: None,
            sleeve_length: None,
            sleeve_length_second: None,
            neck_size: None,
            open_hand: None,
            chest_up: None,
            cuff_width: None,
            cuff_size: None,
            neck_width: None,
            armhole: None,
            armhole_second: None,
            fo_width: None,
            fo: None,
            bottom: None,
            bottom_fold: None,
            full_body: None,
            sleeve_half: None,
            open_fold: None,
            front_pocket_length: None,
            front_pocket_length_by_width: None,
            side_pocket: None,
            side_pocket_length_by_width: None,
            mobile_pocket_length_by_width: None,
        }
    }

    #[test]
    fn no_fix_means_no_changes() {
        let before = measurement(Some(108.0), None);
        assert!(measurement_changes(&before, None).is_empty());
    }

    #[test]
    fn only_changed_fields_are_listed() {
        let before = measurement(Some(108.0), Some(96.0));
        let after = measurement(Some(110.0), Some(96.0));

        let changes = measurement_changes(&before, Some(&after));
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].field, "chest");
        assert_eq!(changes[0].before, "108");
        assert_eq!(changes[0].after, "110");
    }

    #[test]
    fn fraction_changes_preserve_the_third_decimal_place() {
        let before = measurement(Some(42.125), Some(30.5));
        let after = measurement(Some(42.13), Some(30.625));
        let changes = measurement_changes(&before, Some(&after));
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].before, "42 ⅛");
        assert_eq!(changes[0].after, "42.13");
        assert_eq!(changes[1].before, "30 ½");
        assert_eq!(changes[1].after, "30 ⅝");
    }

    #[test]
    fn identical_snapshots_list_nothing() {
        let before = measurement(Some(108.0), None);
        let after = measurement(Some(108.0), None);

        assert!(measurement_changes(&before, Some(&after)).is_empty());
    }
}
