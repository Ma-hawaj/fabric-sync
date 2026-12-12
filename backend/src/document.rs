//! Shared bits between the feature document renderers (invoices, orders):
//! the money/quantity formatting and the minijinja environment setup. One
//! copy of each so the printed figures can't drift between documents.

use minijinja::Environment;

use crate::{config::InvoiceBranding, error::AppError};

/// Currency of the printed amounts. Single-valued by design, matching
/// `CURRENCY` in the frontend's `src/lib/currency.ts`.
pub(crate) const CURRENCY: &str = "BHD";

/// Fils, not cents: BHD is a three-decimal currency. Amounts are still stored
/// and computed to two places (`NUMERIC(10, 2)`), so this only affects how
/// they are written out.
pub(crate) const CURRENCY_DECIMALS: usize = 3;

pub(crate) fn format_amount(value: f64) -> String {
    format!("{value:.CURRENCY_DECIMALS$}")
}

/// Quantities are not money: 3 metres is "3", not "3.000", but 3.25 metres
/// still has to keep its fraction. Trailing zeros are trimmed rather than a
/// fixed precision applied.
pub(crate) fn format_quantity(value: f64) -> String {
    let text = format!("{value:.2}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    text.to_string()
}

/// Inch fractions on measurement sheets. Other decimals keep their precision.
pub(crate) fn format_measurement(value: f64) -> String {
    let magnitude = value.abs();
    let whole = magnitude.trunc();
    let fractions = [
        (0.125, "⅛"),
        (0.25, "¼"),
        (0.375, "⅜"),
        (0.5, "½"),
        (0.625, "⅝"),
        (0.75, "¾"),
        (0.875, "⅞"),
    ];
    for (fraction, symbol) in fractions {
        if (magnitude - whole - fraction).abs() < 1e-9 {
            let sign = if value < 0.0 { "-" } else { "" };
            return if whole == 0.0 {
                format!("{sign}{symbol}")
            } else {
                format!("{sign}{whole} {symbol}")
            };
        }
    }
    value.to_string()
}

/// A measurement the sheet may write as two numbers (armhole "22-33", sleeve
/// length "26-26 ½"): one number, or two joined by a dash when the second was
/// recorded. `None` when neither was measured.
pub(crate) fn format_pair(first: Option<f64>, second: Option<f64>) -> Option<String> {
    match (first, second) {
        (Some(first), Some(second)) => Some(format!(
            "{}-{}",
            format_measurement(first),
            format_measurement(second)
        )),
        (Some(value), None) | (None, Some(value)) => Some(format_measurement(value)),
        (None, None) => None,
    }
}

/// A timestamp as the printed documents write it: the calendar date in the
/// shop's timezone plus the time of day, day-first, e.g. "30-07-2026 12:30".
/// The zone itself is not printed — every document uses the one configured
/// timezone. Pre-formatted like the amounts, so editing a template can't
/// change how a moment is written — serializing the raw timestamp would print
/// UTC RFC 3339 into the page.
pub(crate) fn format_datetime(
    value: &chrono::DateTime<chrono::Utc>,
    timezone: chrono_tz::Tz,
) -> String {
    value
        .with_timezone(&timezone)
        .format("%d-%m-%Y %H:%M")
        .to_string()
}

/// A bare calendar date as the printed documents write it, day-first:
/// "30-07-2026". Dates carry no zone, so there is nothing to convert — this
/// only fixes the field order off the year-first ISO the raw value
/// serializes as.
pub(crate) fn format_date(value: &chrono::NaiveDate) -> String {
    value.format("%d-%m-%Y").to_string()
}

/// A minijinja environment that loads the named template from
/// `INVOICE_TEMPLATE_DIR` when it is set, else the copy embedded in the
/// binary. Both the invoice and the order document live in the same templates
/// directory, so the one env var serves both.
pub(crate) fn template_environment(
    branding: &InvoiceBranding,
    template_name: &'static str,
    embedded: &'static str,
) -> Result<Environment<'static>, AppError> {
    let mut env = Environment::new();
    // Also available to disk overrides that include the shared fitting helper.
    env.add_template(
        "print-fit.html",
        include_str!("../templates/print-fit.html"),
    )?;

    match &branding.template_dir {
        // Loading from disk means the document can be restyled and the change
        // seen on the next request, with no rebuild and no redeploy.
        Some(dir) => env.set_loader(minijinja::path_loader(dir)),
        None => env.add_template(template_name, embedded)?,
    }

    Ok(env)
}

#[cfg(test)]
mod tests {
    #[test]
    fn armhole_prints_one_or_two_numbers() {
        assert_eq!(format_pair(None, None), None);
        assert_eq!(format_pair(Some(22.0), None).as_deref(), Some("22"));
        assert_eq!(
            format_pair(Some(22.0), Some(33.5)).as_deref(),
            Some("22-33 ½")
        );
    }

    use super::*;
    use chrono::TimeZone;

    #[test]
    fn disk_overrides_can_include_the_embedded_print_helper() {
        let directory = std::env::temp_dir().join(format!("print-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(
            directory.join("order.html"),
            "Custom header {% include 'print-fit.html' %}",
        )
        .unwrap();
        let branding = InvoiceBranding {
            name_en: String::new(),
            name_ar: String::new(),
            vat_number: String::new(),
            cr_number: String::new(),
            address_en: String::new(),
            address_ar: String::new(),
            phone: String::new(),
            email: String::new(),
            logo_data_url: None,
            template_dir: Some(directory.to_string_lossy().into_owned()),
        };
        let env = template_environment(&branding, "order.html", "Embedded header").unwrap();
        let html = env.get_template("order.html").unwrap().render(()).unwrap();
        assert!(html.starts_with("Custom header"));
        assert!(html.contains("documentPrintReady"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn measurement_fractions_keep_symbols_and_other_decimals_keep_precision() {
        for (value, expected) in [
            (55.5, "55 ½"),
            (17.25, "17 ¼"),
            (17.75, "17 ¾"),
            (17.125, "17 ⅛"),
            (17.375, "17 ⅜"),
            (17.625, "17 ⅝"),
            (17.875, "17 ⅞"),
            (0.5, "½"),
            (0.125, "⅛"),
            (-17.75, "-17 ¾"),
            (-0.5, "-½"),
            (0.0, "0"),
            (42.0, "42"),
            (17.13, "17.13"),
            (17.123, "17.123"),
            (17.999, "17.999"),
        ] {
            assert_eq!(format_measurement(value), expected);
        }
    }

    #[test]
    fn datetimes_print_day_first_in_the_shop_timezone() {
        let moment = chrono::Utc.with_ymd_and_hms(2026, 7, 30, 9, 30, 0).unwrap();
        // 09:30 UTC is 12:30 in Bahrain (+03, no daylight saving).
        assert_eq!(
            format_datetime(&moment, chrono_tz::Asia::Bahrain),
            "30-07-2026 12:30"
        );
    }

    #[test]
    fn datetimes_follow_whichever_zone_is_configured() {
        let moment = chrono::Utc.with_ymd_and_hms(2026, 7, 30, 9, 30, 0).unwrap();
        assert_eq!(format_datetime(&moment, chrono_tz::UTC), "30-07-2026 09:30");
    }

    #[test]
    fn dates_print_day_first() {
        let date = chrono::NaiveDate::from_ymd_opt(2026, 7, 30).unwrap();
        assert_eq!(format_date(&date), "30-07-2026");
    }

    #[test]
    fn an_unknown_timezone_name_is_rejected() {
        assert!("Mars/Olympus".parse::<chrono_tz::Tz>().is_err());
        assert!("Asia/Bahrain".parse::<chrono_tz::Tz>().is_ok());
    }
}
