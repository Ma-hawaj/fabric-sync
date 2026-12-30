//! Renders an invoice as a self-contained HTML document.
//!
//! The output is deliberately a complete HTML page rather than a PDF. Arabic
//! needs a real text shaper, which the pure-Rust PDF crates don't have, and
//! the browser already is one — so the document is printed to PDF by whatever
//! renders it. Today that is the user's browser, through an iframe; the same
//! HTML can later be handed to a headless browser to produce PDFs with nobody
//! watching, which is why none of this lives in the frontend.
//!
//! Nothing in the page is fetched at render time: styles are inline, the QR
//! code is an inline SVG, and the logo is a `data:` URI.

use base64::Engine;
use minijinja::{context, Environment};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

use crate::{
    config::InvoiceBranding,
    document::{format_amount, format_datetime, format_quantity, CURRENCY},
    error::AppError,
    features::design_options::{service as design_catalog, types::DesignAsset as CatalogAsset},
    state::AppState,
};

use super::{
    designs, service,
    types::{InvoiceDetail, InvoiceDetailLine, InvoiceLineKind, InvoiceParty, OrderDesignValues},
};

/// The copy of the template compiled into the binary, used unless
/// `INVOICE_TEMPLATE_DIR` points somewhere else.
const DEFAULT_TEMPLATE: &str = include_str!("../../../templates/invoice.html");

const TEMPLATE_NAME: &str = "invoice.html";

/// The order design slots, in the order they render on the document. The value
/// in each column is looked up against the catalog; a stored value that
/// matches nothing (older orders predate the catalog, and EMD has no catalog
/// section at all) prints its stored text rather than disappearing.
const SLOT_TITLES: [(&str, &str); 7] = [
    ("النوع", "Thobe"),
    ("الياقة", "Collar"),
    ("الكم", "Sleeve"),
    ("الجيب", "Pocket"),
    ("الجيب الجانبي", "Side Pocket"),
    ("الباتي", "Patti"),
    ("EMD", "EMD"),
];

/// One chip: a slot title and its resolved label, serialized camelCase so the
/// template reads `chip.titleEn` rather than an empty snake_case key.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesignChip<'a> {
    title_ar: &'a str,
    title_en: &'a str,
    label: String,
}

/// The catalog assets live in a generated module whose paths are rows; the
/// lookup is small enough to keep here next to the renderer. Only the label is
/// used — the invoice prints a text list, not illustrations.
fn static_asset(section: &str, slug: &str) -> Option<&'static designs::DesignAsset> {
    designs::DESIGNS
        .iter()
        .find(|asset| asset.section == section && asset.slug == slug)
}

/// A stored design value resolved to its display label. The database row wins
/// (staff-renamed labels); otherwise the compiled-in label is used, and a
/// legacy free-text value like "Saudi" (or an EMD value with no catalog entry)
/// prints as-is.
fn resolve_design(
    category: &str,
    raw: &str,
    catalog: &HashMap<(String, String), CatalogAsset>,
) -> String {
    if let Some(asset) = catalog.get(&(category.to_string(), raw.to_string())) {
        return asset.label.clone();
    }
    match static_asset(category, raw) {
        Some(asset) => asset.label.to_string(),
        None => raw.to_string(),
    }
}

/// A stored design value, trimmed. Matching is exact against the catalog id;
/// anything else stays text.
fn design_value(values: &OrderDesignValues, slot: usize) -> Option<&str> {
    let value = match slot {
        0 => values.thobe_type.as_deref(),
        1 => values.collar.as_deref(),
        2 => values.sleeve.as_deref(),
        3 => values.f_pocket.as_deref(),
        4 => values.s_pocket.as_deref(),
        5 => values.patti.as_deref(),
        6 => values.emd.as_deref(),
        _ => return None,
    };
    let value = value?.trim();
    (!value.is_empty()).then_some(value)
}

/// Every stored design value on one line, as `(category, slug)` pairs with
/// blanks dropped — the invoice resolves all of them in one batched query.
fn design_pairs(values: &OrderDesignValues) -> Vec<(String, String)> {
    [
        ("thob_type", &values.thobe_type),
        ("neck", &values.collar),
        ("sleeve", &values.sleeve),
        ("front_pocket", &values.f_pocket),
        ("side_pocket", &values.s_pocket),
        ("patti", &values.patti),
        ("emd", &values.emd),
    ]
    .into_iter()
    .filter_map(|(category, value)| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| (category.to_string(), value.to_string()))
    })
    .collect()
}

/// The chips for one line, in fixed slot order, so a thobe always prints its
/// type first regardless of which fields were filled in.
fn line_designs(
    values: Option<&OrderDesignValues>,
    catalog: &HashMap<(String, String), CatalogAsset>,
) -> Vec<DesignChip<'static>> {
    let Some(values) = values else {
        return Vec::new();
    };

    SLOT_TITLES
        .iter()
        .enumerate()
        .filter_map(|(slot, (title_ar, title_en))| {
            let raw = design_value(values, slot)?;
            let label = resolve_design(SLOT_SECTIONS[slot], raw, catalog);
            Some(DesignChip {
                title_ar,
                title_en,
                label,
            })
        })
        .collect()
}

/// Which catalog category a slot's values are drawn from. A slot whose value
/// matches no row (or a row with no label yet, as EMD starts out) prints its
/// stored text rather than disappearing.
const SLOT_SECTIONS: [&str; 7] = [
    "thob_type",
    "neck",
    "sleeve",
    "front_pocket",
    "side_pocket",
    "patti",
    "emd",
];

fn environment(branding: &InvoiceBranding) -> Result<Environment<'static>, AppError> {
    crate::document::template_environment(branding, TEMPLATE_NAME, DEFAULT_TEMPLATE)
}

/// Encodes one TLV field: a tag byte, a length byte, then the value's UTF-8
/// bytes. The length is a byte count, which is the thing to be careful about —
/// an Arabic seller name is two bytes per character, so counting characters
/// produces a QR code that scanners reject.
fn tlv_field(tag: u8, value: &str, out: &mut Vec<u8>) {
    let bytes = value.as_bytes();
    // A single length byte caps a field at 255 bytes. Truncating on a
    // character boundary keeps the value valid UTF-8; the alternative is
    // emitting a field whose declared length can't be represented.
    let bytes = if bytes.len() > u8::MAX as usize {
        let mut end = u8::MAX as usize;
        while end > 0 && !value.is_char_boundary(end) {
            end -= 1;
        }
        &value.as_bytes()[..end]
    } else {
        bytes
    };

    out.push(tag);
    out.push(bytes.len() as u8);
    out.extend_from_slice(bytes);
}

/// The base64 TLV payload carried by the QR code on the document: seller name,
/// seller VAT number, timestamp, total including VAT, and the VAT itself.
///
/// This is the tag layout GCC tax authorities have standardised on for the QR
/// on a simplified tax invoice. It has not been validated against any one
/// authority's certification suite — see the note in CLAUDE.md.
fn qr_payload(detail: &InvoiceDetail, branding: &InvoiceBranding) -> String {
    let mut tlv = Vec::new();
    tlv_field(1, &branding.name_ar, &mut tlv);
    tlv_field(2, &branding.vat_number, &mut tlv);
    tlv_field(3, &detail.created_at.to_rfc3339(), &mut tlv);
    tlv_field(4, &format_amount(detail.totals.total), &mut tlv);
    tlv_field(5, &format_amount(detail.totals.vat), &mut tlv);

    base64::engine::general_purpose::STANDARD.encode(tlv)
}

/// Renders the payload as an inline SVG, so the page needs no image request
/// and no JavaScript to display it.
fn qr_svg(payload: &str) -> Result<String, AppError> {
    let code = qrcode::QrCode::new(payload.as_bytes()).map_err(|error| {
        AppError::Template(format!("could not build the invoice QR code: {error}"))
    })?;

    Ok(code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(120, 120)
        .quiet_zone(true)
        .build())
}

pub async fn render_invoice_document(
    state: &AppState,
    invoice_id: uuid::Uuid,
) -> Result<String, AppError> {
    let detail = service::get_invoice(state, invoice_id).await?;
    render_snapshot(state, &detail).await
}

pub(crate) async fn render_snapshot(
    state: &AppState,
    detail: &InvoiceDetail,
) -> Result<String, AppError> {
    let branding = state.invoice_branding();
    let timezone = state.timezone()?;
    let env = environment(branding)?;
    let template = env.get_template(TEMPLATE_NAME)?;

    let payload = qr_payload(&detail, branding);

    // Design chips and line notes, aligned to detail.lines. Kept out of the
    // serialized invoice (see the `design_values` skip) and passed alongside
    // it because the template is the only consumer. The catalog rows behind
    // every stored design value resolve in one batched query.
    let pairs: HashSet<(String, String)> = detail
        .lines
        .iter()
        .filter_map(|line| line.design_values.as_ref())
        .flat_map(design_pairs)
        .collect();
    let catalog = design_catalog::lookup_map(state, &pairs).await?;
    let line_designs: Vec<Vec<DesignChip>> = detail
        .lines
        .iter()
        .map(|line| line_designs(line.design_values.as_ref(), &catalog))
        .collect();
    let line_notes: Vec<Option<String>> = detail
        .lines
        .iter()
        .map(|line| {
            line.design_values
                .as_ref()
                .and_then(|values| values.more_details.as_deref())
                .map(str::trim)
                .filter(|note| !note.is_empty())
                .map(str::to_string)
        })
        .collect();

    Ok(template.render(context! {
        invoice => minijinja::Value::from_serialize(&detail),
        // The invoice's creation moment, with the time of day — kept out of
        // the serialized invoice (which carries the raw timestamp) and passed
        // alongside it because the template is the only consumer.
        // Pre-formatted day-first in the shop's timezone.
        invoice_date_time => format_datetime(&detail.date, timezone),
        target_date => detail.target_date.as_ref().map(crate::document::format_date),
        // Deduplicated here rather than in the template: an invoice can carry
        // orders for several people, each line naming its own, and the header
        // wants each of them once.
        customers => minijinja::Value::from_serialize(billed_customers(&detail)),
        company => minijinja::Value::from_serialize(branding),
        currency => CURRENCY,
        // Amounts are pre-formatted rather than left to the template, so that
        // editing the design can't accidentally change how money is written.
        amounts => minijinja::Value::from_serialize(formatted_amounts(&detail)),
        qr_svg => qr_svg(&payload)?,
        // The VAT rate is printed as a percentage, e.g. "10".
        vat_percent => format_vat_percent(detail.totals.vat_rate),
        // Design chips and free-text notes per line, in the same order as
        // invoice.lines (see the doc comment at the top of the template).
        line_designs => minijinja::Value::from_serialize(&line_designs),
        line_notes => minijinja::Value::from_serialize(&line_notes),
        rows => minijinja::Value::from_serialize(printed_rows(detail)),
    })?)
}

/// One row group of the items table: either a package heading, carrying the
/// only price its contents print with, or a line of `invoice.lines`.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct PrintedRow {
    /// Row number in the first column; packaged lines have none.
    number: Option<usize>,
    package_name: Option<String>,
    package_amount: Option<String>,
    /// Index into `invoice.lines`; `None` on a package heading.
    line: Option<usize>,
    packaged: bool,
}

/// Each package followed by its contents, then everything sold on its own.
fn printed_rows(detail: &InvoiceDetail) -> Vec<PrintedRow> {
    let mut rows = Vec::new();
    let mut number = 0;
    for package in &detail.packages {
        number += 1;
        rows.push(PrintedRow {
            number: Some(number),
            package_name: Some(package.name.clone()),
            package_amount: Some(format_amount(package.price)),
            ..Default::default()
        });
        rows.extend(
            detail
                .lines
                .iter()
                .enumerate()
                .filter(|(_, line)| line.package_id == Some(package.id))
                .map(|(index, _)| PrintedRow {
                    line: Some(index),
                    packaged: true,
                    ..Default::default()
                }),
        );
    }
    for (index, line) in detail.lines.iter().enumerate() {
        if line.package_id.is_none() {
            number += 1;
            rows.push(PrintedRow {
                number: Some(number),
                line: Some(index),
                ..Default::default()
            });
        }
    }
    rows
}

/// Everyone the invoice is for: the named buyer if there is one, otherwise the
/// customers its tailoring lines were measured for, each listed once and in
/// the order their first line appears.
fn billed_customers(detail: &InvoiceDetail) -> Vec<&InvoiceParty> {
    if let Some(buyer) = &detail.buyer {
        return vec![buyer];
    }

    // Family members may share a phone; the name is part of their identity.
    let mut seen = std::collections::HashSet::new();
    detail
        .lines
        .iter()
        .filter_map(|line| line.customer.as_ref())
        .filter(|customer| {
            seen.insert((
                customer.customer_number,
                customer.name.as_str(),
                customer.mobile_no.as_str(),
            ))
        })
        .collect()
}

/// Format a saved VAT rate as a percentage without redundant trailing zeroes.
fn format_vat_percent(rate: f64) -> String {
    format!("{:.4}", rate * 100.0)
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}

/// Format saved invoice and line amounts once, keyed by their template names.
/// Prepaid value stays separate, and total without new VAT uses the saved VAT amount.
fn formatted_amounts(detail: &InvoiceDetail) -> std::collections::BTreeMap<String, String> {
    let totals = &detail.totals;
    let mut amounts = std::collections::BTreeMap::new();

    for (key, value) in [
        ("subtotal", totals.subtotal),
        ("prepaidAmount", totals.prepaid_amount),
        ("urgentCharge", totals.urgent_charge),
        ("deliveryCharge", totals.delivery_charge),
        ("discountAmount", totals.discount_amount),
        ("taxable", totals.taxable),
        ("vat", totals.vat),
        ("giftCardSales", totals.gift_card_sales),
        ("totalWithoutVat", totals.total - totals.vat),
        ("total", totals.total),
        ("giftCardRedeemed", totals.gift_card_redeemed),
        ("amountPaid", totals.amount_paid),
        ("amountCredited", totals.amount_credited),
        ("netTotal", totals.net_total),
        ("cashRefunded", totals.cash_refunded),
        ("giftCardRefunded", totals.gift_card_refunded),
        ("refundDue", totals.refund_due),
        ("balanceDue", totals.balance_due),
    ] {
        amounts.insert(key.to_string(), format_amount(value));
    }

    amounts.insert(
        "discountPercent".to_string(),
        format_quantity(totals.discount),
    );

    for (index, line) in detail.lines.iter().enumerate() {
        amounts.insert(format!("line{index}UnitPrice"), unit_price_amount(line));
        amounts.insert(format!("line{index}Total"), format_amount(line.line_total));
        amounts.insert(
            format!("line{index}UrgentCharge"),
            format_amount(line.urgent_charge),
        );
        amounts.insert(
            format!("line{index}Quantity"),
            format_quantity(line.quantity),
        );
    }

    for (index, redemption) in detail.redemptions.iter().enumerate() {
        amounts.insert(
            format!("redemption{index}"),
            format_amount(redemption.amount),
        );
    }

    amounts
}

/// A direct material sale is priced for the whole quantity, so its derived
/// unit price is left blank when it doesn't multiply back to the line total.
fn unit_price_amount(line: &InvoiceDetailLine) -> String {
    let exact = (line.quantity * line.unit_price - line.line_total).abs() < 1e-6;
    if matches!(line.kind, InvoiceLineKind::Material) && !exact {
        return String::new();
    }
    format_amount(line.unit_price)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_material_unit_price_prints_only_when_it_multiplies_out() {
        let mut line = customer_line("Ali", "33000000");
        assert_eq!(unit_price_amount(&line), "20.000");
        line.kind = InvoiceLineKind::Material;
        (line.quantity, line.unit_price, line.line_total) = (2.5, 11.0, 27.5);
        assert_eq!(unit_price_amount(&line), "11.000");
        (line.quantity, line.unit_price, line.line_total) = (3.0, 3.33, 10.0);
        assert_eq!(unit_price_amount(&line), "");
    }

    #[test]
    fn vat_percent_keeps_fractional_rates() {
        assert_eq!(super::format_vat_percent(0.1), "10");
        assert_eq!(super::format_vat_percent(0.125), "12.5");
        assert_eq!(super::format_vat_percent(0.123456), "12.3456");
        assert_eq!(super::format_vat_percent(0.0), "0");
        assert_eq!(super::format_vat_percent(1.0), "100");
    }

    use super::*;
    use crate::features::invoices::types::OrderDesignValues;

    fn customer_line(name: &str, mobile_no: &str) -> super::super::types::InvoiceDetailLine {
        use super::super::types::{InvoiceDetailLine, InvoiceLineKind, InvoiceParty};
        InvoiceDetailLine {
            kind: InvoiceLineKind::Order,
            item_id: None,
            order_id: Some(uuid::Uuid::nil()),
            package_id: None,
            description: "Cotton".to_string(),
            detail: None,
            customer: Some(InvoiceParty {
                customer_id: None,
                customer_number: None,
                name: name.to_string(),
                mobile_no: mobile_no.to_string(),
                address: None,
            }),
            is_urgent: false,
            urgent_charge: 0.0,
            quantity: 3.0,
            unit: Some("m".to_string()),
            unit_price: 20.0,
            line_total: 20.0,
            taxable: true,
            design_values: None,
        }
    }

    #[test]
    fn a_package_prints_once_with_its_contents_beneath_it() {
        let mut detail = super::tests_support::detail();
        let id = uuid::Uuid::from_u128(1);
        detail.packages = vec![super::super::types::InvoiceDetailPackage {
            id,
            name: "Eid Package".into(),
            price: 30.0,
        }];
        let mut packaged = customer_line("Ali", "33000000");
        packaged.package_id = Some(id);
        detail.lines = vec![customer_line("Ali", "33000000"), packaged];

        let rows = printed_rows(&detail);

        assert_eq!(rows[0].package_amount.as_deref(), Some("30.000"));
        assert_eq!((rows[1].line, rows[1].packaged), (Some(1), true));
        assert_eq!((rows[2].line, rows[2].number), (Some(0), Some(2)));
    }

    #[test]
    fn billed_customers_preserve_family_members_sharing_a_phone() {
        let mut detail = super::tests_support::detail();
        detail.lines = vec![
            customer_line("Ahmed", "33112233"),
            customer_line("Omar", "33112233"),
            customer_line("Ahmed", "33112233"),
            customer_line("Ahmed", "33445566"),
        ];
        let customers = billed_customers(&detail);
        assert_eq!(
            customers
                .iter()
                .map(|customer| (customer.name.as_str(), customer.mobile_no.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("Ahmed", "33112233"),
                ("Omar", "33112233"),
                ("Ahmed", "33445566"),
            ]
        );
    }

    #[test]
    fn an_explicit_buyer_remains_the_billed_contact() {
        let mut detail = super::tests_support::detail();
        detail.buyer = Some(super::super::types::InvoiceParty {
            customer_id: None,
            customer_number: None,
            name: "Family contact".to_string(),
            mobile_no: "33112233".to_string(),
            address: None,
        });
        detail.lines = vec![customer_line("Omar", "33112233")];
        let customers = billed_customers(&detail);
        assert_eq!(customers.len(), 1);
        assert_eq!(customers[0].name, "Family contact");
    }

    #[test]
    fn the_document_prints_each_customers_id() {
        let mut detail = super::tests_support::detail();
        let mut first = customer_line("Ahmed", "33112233");
        first.customer.as_mut().unwrap().customer_number = Some(23);
        let mut namesake = customer_line("Ahmed", "33112233");
        namesake.customer.as_mut().unwrap().customer_number = Some(24);
        detail.lines = vec![first, namesake];
        let html = render_test_document(&detail, vec![Vec::new(), Vec::new()]);
        assert!(html.contains("Customer ID"));
        assert!(html.contains("C-23"));
        assert!(html.contains("C-24"));

        detail.lines.clear();
        let html = render_test_document(&detail, Vec::new());
        assert!(!html.contains("Customer ID"));
    }

    #[test]
    fn a_walk_in_invoice_has_no_billed_customers() {
        assert!(billed_customers(&super::tests_support::detail()).is_empty());
    }

    /// An empty catalog, so the lookup falls back to the compiled-in one —
    /// what the documents behaved like before the database catalog existed.
    fn empty_catalog() -> HashMap<(String, String), CatalogAsset> {
        HashMap::new()
    }

    fn catalog_with(asset: CatalogAsset) -> HashMap<(String, String), CatalogAsset> {
        HashMap::from([((asset.category.clone(), asset.slug.clone()), asset)])
    }

    fn catalog_asset(category: &str, slug: &str, label: &str) -> CatalogAsset {
        CatalogAsset {
            category: category.to_string(),
            slug: slug.to_string(),
            label: label.to_string(),
            image: None,
            image_mime: String::new(),
        }
    }

    fn branding() -> InvoiceBranding {
        InvoiceBranding {
            name_en: "Fabric Sync".to_string(),
            name_ar: "متجر".to_string(),
            vat_number: "200000000000002".to_string(),
            cr_number: "12345".to_string(),
            address_en: String::new(),
            address_ar: String::new(),
            phone: String::new(),
            email: String::new(),
            logo_data_url: None,
            template_dir: None,
        }
    }

    #[test]
    fn a_tlv_field_is_tag_length_then_value() {
        let mut out = Vec::new();
        tlv_field(1, "AB", &mut out);
        assert_eq!(out, vec![1, 2, b'A', b'B']);
    }

    #[test]
    fn a_tlv_length_counts_bytes_not_characters() {
        let mut out = Vec::new();
        // Four Arabic characters, two bytes each.
        tlv_field(1, "متجر", &mut out);
        assert_eq!(out[0], 1);
        assert_eq!(out[1], 8);
        assert_eq!(out.len(), 10);
    }

    #[test]
    fn an_overlong_value_is_truncated_on_a_character_boundary() {
        let mut out = Vec::new();
        // 200 two-byte characters is 400 bytes, well over what one length
        // byte can describe.
        let long = "م".repeat(200);
        tlv_field(1, &long, &mut out);

        let length = out[1] as usize;
        assert_eq!(out.len(), length + 2);
        assert!(std::str::from_utf8(&out[2..]).is_ok());
    }

    #[test]
    fn the_default_template_compiles() {
        let env = environment(&branding()).unwrap();
        assert!(env.get_template(TEMPLATE_NAME).is_ok());
    }

    fn render_test_document(detail: &InvoiceDetail, line_designs: Vec<Vec<DesignChip>>) -> String {
        let env = environment(&branding()).unwrap();
        env.get_template(TEMPLATE_NAME)
            .unwrap()
            .render(context! {
                invoice => minijinja::Value::from_serialize(detail),
                invoice_date_time => format_datetime(&detail.date, chrono_tz::Asia::Bahrain),
                target_date => detail.target_date.as_ref().map(crate::document::format_date),
                customers => minijinja::Value::from_serialize(billed_customers(detail)),
                company => minijinja::Value::from_serialize(branding()),
                currency => CURRENCY,
                amounts => minijinja::Value::from_serialize(formatted_amounts(detail)),
                qr_svg => qr_svg(&qr_payload(detail, &branding())).unwrap(),
                vat_percent => "10",
                line_designs => minijinja::Value::from_serialize(&line_designs),
                line_notes => vec![None::<String>; detail.lines.len()],
                rows => minijinja::Value::from_serialize(printed_rows(detail)),
            })
            .unwrap()
    }

    #[test]
    fn the_document_lists_designs_without_illustrations() {
        let mut detail = tests_support::detail();
        detail.lines.push(customer_line("Ahmed", "33112233"));
        let chips = line_designs(
            Some(&values(Some("thobx"), None, None, None, None, None, None)),
            &empty_catalog(),
        );
        let html = render_test_document(&detail, vec![chips]);
        assert!(html.contains("design-list"));
        assert!(html.contains("Thobe: Thobx"));
        assert!(!html.contains("design-panel"));
        assert!(!html.contains("<img"));
    }

    /// Cover mixed funding, discounts, urgency, and payments without recalculating saved VAT.
    #[test]
    fn printed_totals_without_vat_use_saved_tax_and_ignore_payments() {
        for (total, vat, gift_cards, discount, urgent_charge, paid, expected_net) in [
            (100.0, 9.09, 0.0, 0.0, 0.0, 0.0, "90.910"),
            (80.0, 7.27, 0.0, 10.0, 0.0, 0.0, "72.730"),
            (110.0, 10.0, 0.0, 0.0, 10.0, 0.0, "100.000"),
            (300.0, 27.27, 200.0, 0.0, 0.0, 60.0, "272.730"),
            (200.0, 18.18, 200.0, 0.0, 0.0, 60.0, "181.820"),
            (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, "0.000"),
        ] {
            let mut detail = tests_support::detail();
            detail.totals.total = total;
            detail.totals.vat = vat;
            detail.totals.taxable = total - vat;
            detail.totals.gift_card_sales = gift_cards;
            detail.totals.discount_amount = discount;
            detail.totals.urgent_charge = urgent_charge;
            detail.totals.amount_paid = paid;
            detail.totals.balance_due = total - paid;
            let html = render_test_document(&detail, Vec::new());
            let prices = html
                .split("aria-label=\"Invoice price totals\"")
                .nth(1)
                .unwrap()
                .split("</table>")
                .next()
                .unwrap();
            let rows: Vec<_> = prices.split("<tr").skip(1).collect();
            assert_eq!(rows.len(), 3);
            assert!(rows[0].contains("Total without VAT"));
            assert!(rows[0].contains(&format!("BHD {expected_net}")));
            assert!(rows[1].contains("VAT 10%"));
            assert!(rows[1].contains(&format!("BHD {}", format_amount(vat))));
            assert!(rows[2].contains("Total incl. VAT"));
            assert!(rows[2].contains(&format!("BHD {}", format_amount(total))));
            assert!(!prices.contains("Balance due"));
            assert!(html.contains("Payments &amp; credits"));
            assert!(html.contains("Balance due"));
            assert_eq!(
                html.contains("aria-label=\"Price breakdown\""),
                discount > 0.0 || urgent_charge > 0.0 || gift_cards > 0.0
            );
        }
    }

    #[test]
    fn printed_credits_and_refunds_leave_the_original_price_totals_intact() {
        let mut detail = tests_support::detail();
        detail.totals.amount_credited = 30.0;
        detail.totals.net_total = 70.0;
        detail.totals.cash_refunded = 10.0;
        detail.totals.gift_card_refunded = 20.0;
        detail.totals.refund_due = 5.0;
        let html = render_test_document(&detail, Vec::new());
        assert!(html.contains("BHD 90.910"));
        assert!(html.contains("BHD 100.000"));
        for label in [
            "Return credits",
            "After credits",
            "Refunds paid back",
            "Restored to gift cards",
            "Refund due",
        ] {
            assert!(html.contains(label), "missing {label}");
        }
        assert!(html.contains("BHD 70.000"));
        assert!(html.contains("BHD 5.000"));
    }

    #[test]
    fn the_document_prints_collection_urgency_and_customer_address() {
        let mut detail = tests_support::detail();
        detail.collection_method = "delivery".to_string();
        detail.totals.urgent_charge = 10.0;
        detail.buyer = Some(InvoiceParty {
            customer_id: None,
            customer_number: None,
            name: "Buyer".to_string(),
            mobile_no: "12345".to_string(),
            address: Some("Building 1 <Road 2>".to_string()),
        });
        let html = render_test_document(&detail, Vec::new());
        assert!(html.contains("Delivery"));
        assert!(html.contains("Urgent charges (incl. VAT)"));
        assert!(html.contains("10.000"));
        assert!(html.contains("Building 1 &lt;Road 2&gt;"));
        detail.totals.urgent_charge = 0.0;
        detail.collection_method = "pickup".to_string();
        let html = render_test_document(&detail, Vec::new());
        assert!(html.contains("Pickup"));
        assert!(!html.contains("Urgent"));
    }

    #[test]
    fn amounts_are_written_to_three_decimal_places() {
        assert_eq!(format_amount(12.5), "12.500");
    }

    #[test]
    fn datetimes_print_day_first_in_the_shop_timezone() {
        use chrono::TimeZone;
        // 09:30 UTC is 12:30 in Bahrain (+03, no daylight saving).
        assert_eq!(
            format_datetime(
                &chrono::Utc.with_ymd_and_hms(2026, 7, 30, 9, 30, 0).unwrap(),
                chrono_tz::Asia::Bahrain,
            ),
            "30-07-2026 12:30"
        );
    }

    #[test]
    fn the_qr_payload_is_decodable_base64_carrying_the_five_fields() {
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(qr_payload(&super::tests_support::detail(), &branding()))
            .unwrap();

        // Walk the TLV structure and collect the tags in order.
        let mut tags = Vec::new();
        let mut cursor = 0;
        while cursor < decoded.len() {
            tags.push(decoded[cursor]);
            let length = decoded[cursor + 1] as usize;
            cursor += 2 + length;
        }

        assert_eq!(tags, vec![1, 2, 3, 4, 5]);
        assert_eq!(cursor, decoded.len());
    }

    fn values(
        thobe_type: Option<&str>,
        collar: Option<&str>,
        sleeve: Option<&str>,
        f_pocket: Option<&str>,
        s_pocket: Option<&str>,
        patti: Option<&str>,
        emd: Option<&str>,
    ) -> OrderDesignValues {
        OrderDesignValues {
            thobe_type: thobe_type.map(str::to_string),
            collar: collar.map(str::to_string),
            sleeve: sleeve.map(str::to_string),
            f_pocket: f_pocket.map(str::to_string),
            s_pocket: s_pocket.map(str::to_string),
            patti: patti.map(str::to_string),
            emd: emd.map(str::to_string),
            more_details: None,
        }
    }

    #[test]
    fn chips_follow_the_fixed_slot_order() {
        let chips = line_designs(
            Some(&values(
                Some("thobx"),
                Some("3"),
                Some("open"),
                Some("round"),
                Some("2"),
                Some("normal"),
                Some("6"),
            )),
            &empty_catalog(),
        );
        assert_eq!(
            chips.iter().map(|c| c.title_en).collect::<Vec<_>>(),
            vec![
                "Thobe",
                "Collar",
                "Sleeve",
                "Pocket",
                "Side Pocket",
                "Patti",
                "EMD"
            ]
        );
        assert_eq!(
            chips.iter().map(|c| c.label.as_str()).collect::<Vec<_>>(),
            vec!["Thobx", "3", "Open", "Round", "2", "Normal", "6"]
        );
    }

    #[test]
    fn an_emd_value_prints_its_stored_text() {
        let chips = line_designs(
            Some(&values(None, None, None, None, None, None, Some("6"))),
            &empty_catalog(),
        );
        assert_eq!(chips.len(), 1);
        assert_eq!(chips[0].title_en, "EMD");
        assert_eq!(chips[0].label, "6");
    }

    #[test]
    fn a_compiled_in_design_prints_its_label() {
        let chips = line_designs(
            Some(&values(Some("thobx"), None, None, None, None, None, None)),
            &empty_catalog(),
        );
        assert_eq!(chips.len(), 1);
        assert_eq!(chips[0].label, "Thobx");
    }

    #[test]
    fn an_uncatalogued_value_prints_as_stored() {
        // The dev seed predates the catalog and stores human values like
        // "Saudi"; those still have to survive onto the document.
        let chips = line_designs(
            Some(&values(
                Some("Saudi"),
                Some("Round"),
                Some("Cuff"),
                None,
                None,
                None,
                None,
            )),
            &empty_catalog(),
        );
        assert_eq!(chips.len(), 3);
        assert_eq!(chips[0].label, "Saudi");
        assert_eq!(chips[2].label, "Cuff");
    }

    #[test]
    fn surrounding_whitespace_does_not_break_the_catalog_lookup() {
        let chips = line_designs(
            Some(&values(
                Some("  thobx  "),
                None,
                None,
                None,
                None,
                None,
                None,
            )),
            &empty_catalog(),
        );
        assert_eq!(chips.len(), 1);
        assert_eq!(chips[0].label, "Thobx");
    }

    #[test]
    fn chips_serialize_camelcase_for_the_template() {
        // The template reads `chip.titleEn` — a snake_case key would render an
        // empty title, leaving no clue which slot the label belongs to.
        let chips = line_designs(
            Some(&values(Some("thobx"), None, None, None, None, None, None)),
            &empty_catalog(),
        );
        let value = serde_json::to_value(&chips).unwrap();
        assert_eq!(value[0]["titleAr"], "النوع");
        assert_eq!(value[0]["titleEn"], "Thobe");
        assert_eq!(value[0]["label"], "Thobx");
        assert!(value[0]["image"].is_null());
    }

    #[test]
    fn blank_values_and_retail_lines_produce_no_chips() {
        let blank = values(Some("   "), None, None, None, None, None, None);
        assert!(line_designs(Some(&blank), &empty_catalog()).is_empty());
        assert!(line_designs(None, &empty_catalog()).is_empty());
    }

    #[test]
    fn a_database_row_overrides_the_compiled_in_label() {
        // Staff renamed the option: the printed list follows the row's label.
        let catalog = catalog_with(catalog_asset("thob_type", "thobx", "Renamed"));
        let chips = line_designs(
            Some(&values(Some("thobx"), None, None, None, None, None, None)),
            &catalog,
        );
        assert_eq!(chips.len(), 1);
        assert_eq!(chips[0].label, "Renamed");
    }

    #[test]
    fn design_pairs_collect_every_stored_value_once_per_slot() {
        let pairs = design_pairs(&values(
            Some(" thobx "),
            Some(""),
            None,
            Some("round"),
            Some("type-2"),
            Some("   "),
            Some("6"),
        ));
        assert_eq!(
            pairs,
            vec![
                ("thob_type".to_string(), "thobx".to_string()),
                ("front_pocket".to_string(), "round".to_string()),
                ("side_pocket".to_string(), "type-2".to_string()),
                ("emd".to_string(), "6".to_string()),
            ]
        );
    }
}

#[cfg(test)]
mod tests_support {
    use chrono::{NaiveDate, TimeZone, Utc};

    use super::super::types::{InvoiceDetail, InvoiceTotalsBreakdown};

    pub fn detail() -> InvoiceDetail {
        InvoiceDetail {
            kind: "sale".into(),
            document_kind: "tax_invoice".into(),
            created_by: None,
            readiness: Default::default(),
            id: uuid::Uuid::nil(),
            invoice_number: 1,
            date: Utc.with_ymd_and_hms(2026, 7, 30, 9, 30, 0).unwrap(),
            target_date: Some(NaiveDate::from_ymd_opt(2026, 8, 6).unwrap()),
            created_at: Utc.with_ymd_and_hms(2026, 7, 30, 9, 30, 0).unwrap(),
            branch_name: None,
            issuing_branch_name: None,
            collection_method: "pickup".to_string(),
            buyer: None,
            payment_status: "paid".to_string(),
            payment_method: None,
            collected: true,
            order_count: 0,
            collected_order_count: 0,
            last_collected_at: None,
            lines: Vec::new(),
            packages: Vec::new(),
            redemptions: Vec::new(),
            payments: Vec::new(),
            has_adjustments: false,
            totals: InvoiceTotalsBreakdown {
                delivery_charge: 0.0,
                prepaid_amount: 0.0,
                sales_amount: 0.0,
                urgent_charge: 0.0,
                amount_credited: 0.0,
                cash_refunded: 0.0,
                gift_card_refunded: 0.0,
                net_total: 100.0,
                net_amount_paid: 100.0,
                net_gift_card_redeemed: 0.0,
                refund_due: 0.0,
                subtotal: 100.0,
                discount: 0.0,
                discount_unit: "amount".to_string(),
                discount_amount: 0.0,
                taxable: 90.91,
                vat_rate: 0.1,
                vat: 9.09,
                gift_card_sales: 0.0,
                total: 100.0,
                gift_card_redeemed: 0.0,
                amount_paid: 100.0,
                balance_due: 0.0,
            },
        }
    }
}
