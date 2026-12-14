//! Renders `templates/tracking.html`. As with the printed invoice, dates are
//! formatted here so the template stays presentational.

use minijinja::context;

use crate::{
    document::{format_date, format_datetime, template_environment},
    error::AppError,
    state::AppState,
};

use super::types::InvoiceTracking;

const TEMPLATE_NAME: &str = "tracking.html";
const DEFAULT_TEMPLATE: &str = include_str!("../../../templates/tracking.html");

pub fn render(state: &AppState, tracking: &InvoiceTracking) -> Result<String, AppError> {
    let branding = state.invoice_branding();
    let timezone = state.timezone()?;
    let env = template_environment(branding, TEMPLATE_NAME, DEFAULT_TEMPLATE)?;
    let orders: Vec<_> = tracking
        .orders
        .iter()
        .map(|order| {
            context! {
                order_number => order.order_number,
                garment => order.garment,
                step => order.step,
                position => order.step_position,
                collected => order.collected,
                ready_at => order.ready_at.map(|at| format_datetime(&at, timezone)),
            }
        })
        .collect();
    Ok(env.get_template(TEMPLATE_NAME)?.render(context! {
        found => true,
        company => minijinja::Value::from_serialize(branding),
        invoice_reference => tracking.invoice_reference,
        invoice_date => format_date(&tracking.invoice_date.with_timezone(&timezone).date_naive()),
        target_date => tracking.target_date.as_ref().map(format_date),
        delivery => tracking.collection_method == "delivery",
        pickup_location => tracking.pickup_location,
        orders => orders,
    })?)
}

pub fn render_not_found(state: &AppState) -> Result<String, AppError> {
    let branding = state.invoice_branding();
    let env = template_environment(branding, TEMPLATE_NAME, DEFAULT_TEMPLATE)?;
    Ok(env.get_template(TEMPLATE_NAME)?.render(context! {
        found => false,
        company => minijinja::Value::from_serialize(branding),
    })?)
}
