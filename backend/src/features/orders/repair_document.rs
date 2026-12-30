//! Renders a repair as a self-contained HTML slip.
//!
//! The same reasoning as the invoice/order documents: HTML rather than PDF
//! because Arabic needs a real text shaper and the browser already is one.
//! Nothing in the page is fetched at render time: styles are inline and the
//! logo (if any) is a `data:` URI.

use std::collections::BTreeMap;

use minijinja::{context, Environment};
use serde::Serialize;

use crate::{
    config::InvoiceBranding,
    document::{format_datetime, format_measurement},
    error::AppError,
    features::customers::types::Measurement,
    state::AppState,
};

use super::{document, repository, service, types::RepairListItem};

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
        (
            "bottomFold",
            "Bottom Fold",
            before.bottom_fold,
            after.bottom_fold,
        ),
        ("fullBody", "Full Body", before.full_body, after.full_body),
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

    let texts: [(&'static str, &'static str, &Option<String>, &Option<String>); 7] = [
        ("armhole", "Armhole", &before.armhole, &after.armhole),
        (
            "sleeveLength",
            "Sleeve Length",
            &before.sleeve_length,
            &after.sleeve_length,
        ),
        ("bottom", "Bottom", &before.bottom, &after.bottom),
        (
            "sleeveHalf",
            "Sleeve Half",
            &before.sleeve_half,
            &after.sleeve_half,
        ),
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
    repair_id: uuid::Uuid,
) -> Result<String, AppError> {
    let repair = repository::get_repair(state, repair_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("repair {repair_id} not found")))?;

    // A tailored garment was cut to a snapshot the fix is compared with. A
    // premade product was cut to nobody's measurements, so there is no before.
    let original = match repair.order_id {
        Some(order_id) => Some(service::get_order(state, order_id).await?.measurement),
        None => None,
    };
    let fixed = match repair.fixed_measurement_id {
        Some(id) => crate::features::customers::repository::get_measurement(state, id).await?,
        None => None,
    };
    // The slip always carries measurements: a premade product booked in
    // without any shows the customer's latest record.
    let on_file = match (&original, &fixed) {
        (None, None) => {
            crate::features::customers::repository::latest_customer_measurement(
                state,
                repair.customer_id,
            )
            .await?
        }
        _ => None,
    };

    render_slip(
        &repair,
        original.as_ref(),
        fixed.as_ref(),
        on_file.as_ref(),
        state.invoice_branding(),
        state.timezone()?,
    )
}

fn render_slip(
    repair: &RepairListItem,
    original: Option<&Measurement>,
    fixed: Option<&Measurement>,
    on_file: Option<&Measurement>,
    branding: &InvoiceBranding,
    timezone: chrono_tz::Tz,
) -> Result<String, AppError> {
    let changes = original.map_or_else(Vec::new, |before| measurement_changes(before, fixed));
    let by_field: BTreeMap<_, _> = changes
        .iter()
        .map(|change| (change.field, change))
        .collect();
    let drawn = fixed.or(original).or(on_file);
    // Every recorded value the drawing has no slot for still has to reach the
    // workshop, changed or not.
    let recorded = measurement_changes(&Measurement::default(), drawn);
    let off_sheet_changes: Vec<_> = changes
        .iter()
        .filter(|change| !document::has_thobe_slot(change.field))
        .collect();
    let off_sheet_values: Vec<_> = recorded
        .iter()
        .filter(|value| {
            !document::has_thobe_slot(value.field) && !by_field.contains_key(value.field)
        })
        .collect();

    let env = environment(branding)?;
    let template = env.get_template(TEMPLATE_NAME)?;

    Ok(template.render(context! {
        repair => minijinja::Value::from_serialize(repair),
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
        measurement_changes => minijinja::Value::from_serialize(&changes),
        thob_changes => minijinja::Value::from_serialize(&by_field),
        off_sheet_changes => minijinja::Value::from_serialize(&off_sheet_changes),
        off_sheet_values => minijinja::Value::from_serialize(&off_sheet_values),
        thob_values => drawn.map(document::formatted_measurement),
        on_file_date => on_file.map(|m| m.date.to_string()),
        has_fix => fixed.is_some(),
        is_premade => original.is_none(),
        ..document::thobe_drawing()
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
            neck_size: None,
            open_hand: None,
            chest_up: None,
            cuff_width: None,
            cuff_size: None,
            neck_width: None,
            armhole: None,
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

    fn slip(before: Option<Measurement>, after: Option<Measurement>) -> String {
        slip_with(before, after, None)
    }

    fn slip_with(
        before: Option<Measurement>,
        after: Option<Measurement>,
        on_file: Option<Measurement>,
    ) -> String {
        let repair = RepairListItem {
            id: Uuid::nil(),
            order_id: before.as_ref().map(|_| Uuid::nil()),
            order_number: before.as_ref().map(|_| 12),
            product_item_id: before.is_none().then(Uuid::nil),
            invoice_id: Uuid::nil(),
            invoice_number: 7,
            repair_invoice_id: Uuid::nil(),
            repair_invoice_number: 4,
            pickup_invoice_id: Uuid::nil(),
            customer_id: Uuid::nil(),
            customer_name: "Ali".into(),
            customer_mobile: "39001234".into(),
            garment: "White Thobe L".into(),
            reason: "Too tight".into(),
            reported_on: NaiveDate::from_ymd_opt(2026, 8, 1).unwrap(),
            charge: 0.0,
            invoice_total: 0.0,
            balance_due: 0.0,
            payment_status: "paid".into(),
            status: "open".into(),
            completed_at: None,
            received_at: None,
            fixed_measurement_id: after.as_ref().map(|m| m.id),
            notes: None,
        };
        let branding = InvoiceBranding {
            name_en: "Fabric Sync".into(),
            name_ar: "متجر".into(),
            vat_number: String::new(),
            cr_number: String::new(),
            address_en: String::new(),
            address_ar: String::new(),
            phone: String::new(),
            email: String::new(),
            logo_data_url: None,
            template_dir: None,
        };
        render_slip(
            &repair,
            before.as_ref(),
            after.as_ref(),
            on_file.as_ref(),
            &branding,
            chrono_tz::Asia::Bahrain,
        )
        .unwrap()
    }

    #[test]
    fn a_fix_is_marked_on_the_diagram_with_the_old_value_struck_through() {
        let before = measurement(Some(108.0), Some(96.0));
        let mut after = measurement(Some(110.0), Some(96.0));
        after.hip = Some(50.0);
        let html = slip(Some(before), Some(after));

        assert_eq!(html.matches("<svg ").count(), 1);
        assert!(!html.contains("<table"));
        assert!(html.contains(r#"class="thob-before">108</text>"#));
        assert!(html.contains(r#"class="thob-value">110</text>"#));
        // Newly recorded, so there is no old number to strike.
        assert!(html.contains(r#"class="thob-before">—</text>"#));
        // Unchanged values print plainly.
        assert!(html.contains(r#"class="thob-value">96</text>"#));
        assert_eq!(html.matches(r#"thob-halo-changed">"#).count(), 2);
        assert!(!html.contains(r#"<ul class="off-sheet">"#));
    }

    #[test]
    fn a_cleared_measurement_still_shows_on_the_diagram() {
        let html = slip(
            Some(measurement(Some(108.0), None)),
            Some(measurement(None, None)),
        );
        assert!(html.contains(r#"class="thob-before">108</text>"#));
        assert!(html.contains(r#"class="thob-value">—</text>"#));
    }

    #[test]
    fn changes_without_a_slot_are_listed_under_the_diagram() {
        let before = measurement(Some(108.0), None);
        let mut after = before.clone();
        after.mobile_pocket_length_by_width = Some("6 <x> 4".into());
        let html = slip(Some(before), Some(after));

        assert!(html.contains("Mobile Pocket L×W"));
        assert!(html.contains("6 &lt;x&gt; 4"));
        assert!(!html.contains(r#"thob-halo-changed">"#));
    }

    #[test]
    fn without_a_fix_the_original_measurements_are_drawn() {
        let html = slip(Some(measurement(Some(108.0), None)), None);
        assert!(html.contains("No measurement changes recorded"));
        assert!(html.contains(r#"class="thob-value">108</text>"#));
        assert!(!html.contains(r#"class="thob-before">"#));
    }

    #[test]
    fn a_premade_product_shows_its_name_and_the_measurements_to_fit_plainly() {
        let mut target = measurement(Some(110.0), None);
        target.mobile_pocket_length_by_width = Some("6 x 4".into());
        let html = slip(None, Some(target));
        assert!(html.contains("White Thobe L"));
        assert!(!html.contains("ORD-"));
        assert!(html.contains(r#"class="thob-value">110</text>"#));
        assert!(html.contains("6 x 4"));
        // It was cut to nobody's measurements: nothing was changed or struck.
        assert!(!html.contains(r#"class="thob-before">"#));
        assert!(!html.contains("<s>"));
    }

    #[test]
    fn unchanged_values_without_a_slot_are_printed_plainly() {
        let mut before = measurement(Some(108.0), None);
        before.mobile_pocket_length_by_width = Some("6 x 4".into());
        let mut after = before.clone();
        after.chest = Some(110.0);
        for html in [
            slip(Some(before.clone()), None),
            slip(Some(before), Some(after)),
        ] {
            assert!(html.contains("Mobile Pocket L×W: <bdi>6 x 4</bdi>"));
        }
    }

    #[test]
    fn a_premade_product_without_its_own_measurements_shows_the_ones_on_file() {
        let html = slip_with(None, None, Some(measurement(Some(108.0), None)));
        assert!(html.contains(r#"class="thob-value">108</text>"#));
        assert!(html.contains("recorded on 2026-07-01"));
        assert!(!html.contains("Fit to these measurements"));
    }

    #[test]
    fn a_customer_never_measured_gets_a_note_instead_of_a_drawing() {
        let html = slip(None, None);
        assert!(html.contains("Too tight"));
        assert!(html.contains("No measurements on file for this customer."));
        assert_eq!(html.matches("<svg ").count(), 0);
    }
}
