use std::collections::{HashMap, HashSet};

use chrono::NaiveDate;

use crate::{
    error::AppError,
    features::{
        customers::{
            repository as customers_repository,
            types::{measurement_values_equal, validate_measurement},
        },
        gift_cards::{repository as gift_cards_repository, service as gift_cards_service},
        materials::repository as materials_repository,
        products::repository as products_repository,
        returns::repository as returns_repository,
    },
    list::{self, ListParams},
    state::AppState,
    stock_ledger::{Actor, Reason, StockContext},
};

use uuid::Uuid;

use super::{
    packages, repository,
    types::{
        CollectedInvoice, CorrectPaymentInput, CorrectedPayment, CreateGiftCardLineInput,
        CreateInvoiceInput, CreateMaterialLineInput, CreateOrderInput, CreatePaymentInput,
        CreateProductLineInput, CreatedInvoice, DiscountUnit, GiftCardRedemptionInput,
        InvoiceCustomerInput, InvoiceDetail, InvoiceEdit, InvoiceListItem, InvoiceTotalsBreakdown,
        IssuedGiftCard, MaterialSource, NewCustomerInput, PaymentSummary, RecordPaymentInput,
        RecordedPayment, RemovePaymentInput,
    },
};
use crate::features::customers::types::{normalize_customer_identity, CreateMeasurementInput};

pub async fn list_invoices(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<InvoiceListItem>, AppError> {
    repository::list_invoices(state, params).await
}

/// Reads one invoice with its lines and the arithmetic behind its total.
pub async fn get_invoice(state: &AppState, invoice_id: Uuid) -> Result<InvoiceDetail, AppError> {
    let rows = repository::fetch_invoice_detail(state, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;

    let invoice = rows.invoice;
    let accounting = repository::voucher_accounting(state.db(), invoice_id).await?;

    // Rebuild merchandise discounts separately from voucher funding. Tax comes
    // from the issued snapshot so configuration changes cannot
    // rewrite an existing document's amounts.
    let taxable_subtotal: f64 = rows
        .lines
        .iter()
        .filter(|line| !matches!(line.kind, super::types::InvoiceLineKind::GiftCard))
        .map(|line| line.line_total)
        .sum();
    let gift_card_sales: f64 = rows
        .lines
        .iter()
        .filter(|line| matches!(line.kind, super::types::InvoiceLineKind::GiftCard))
        .map(|line| line.line_total)
        .sum();

    let discount_unit = match invoice.discount_unit.as_str() {
        "percent" => DiscountUnit::Percent,
        _ => DiscountUnit::Amount,
    };
    let totals = breakdown(
        taxable_subtotal,
        gift_card_sales,
        invoice.discount,
        discount_unit,
        invoice.urgent_charge + invoice.delivery_charge,
        invoice.vat_rate,
        accounting.prepaid_amount,
    );

    let payments = repository::list_payments(state.db(), invoice_id).await?;

    Ok(InvoiceDetail {
        kind: invoice.kind,
        document_kind: accounting.document_kind,
        readiness: crate::features::orders::readiness::summary(state.db(), invoice_id).await?,
        collection_method: invoice.collection_method,
        id: invoice.id,
        invoice_number: invoice.invoice_number,
        date: invoice.date,
        target_date: invoice.target_date,
        created_at: invoice.created_at,
        created_by: invoice.created_by,
        branch_name: invoice.branch_name,
        issuing_branch_name: invoice.issuing_branch_name,
        buyer: invoice.buyer,
        payment_status: invoice.payment_status,
        payment_method: invoice.payment_method,
        collected: invoice.collected,
        order_count: invoice.order_count,
        collected_order_count: invoice.collected_order_count,
        last_collected_at: invoice.last_collected_at,
        lines: rows.lines,
        packages: rows.packages,
        redemptions: rows.redemptions,
        payments,
        has_adjustments: invoice.has_adjustments,
        totals: InvoiceTotalsBreakdown {
            prepaid_amount: accounting.prepaid_amount,
            sales_amount: accounting.sales_amount,
            urgent_charge: invoice.urgent_charge,
            delivery_charge: invoice.delivery_charge,
            subtotal: totals.subtotal,
            discount: invoice.discount,
            discount_unit: invoice.discount_unit,
            discount_amount: totals.discount_amount,
            taxable: invoice.taxable_amount,
            vat_rate: invoice.vat_rate,
            vat: invoice.vat_amount,
            gift_card_sales: totals.gift_card_sales,
            // The recomputed total and the stored one agree by construction —
            // same function, same inputs — but the stored figure is what was
            // actually charged, so it is the one that gets printed.
            total: invoice.total_price,
            gift_card_redeemed: invoice.gift_card_redeemed,
            amount_paid: invoice.amount_paid,
            amount_credited: invoice.amount_credited,
            cash_refunded: invoice.cash_refunded,
            gift_card_refunded: invoice.gift_card_refunded,
            net_total: invoice.net_total,
            net_amount_paid: invoice.net_amount_paid,
            net_gift_card_redeemed: invoice.net_gift_card_redeemed,
            refund_due: invoice.refund_due,
            balance_due: invoice.balance_due,
        },
    })
}

/// The invoice's money state, derived from the ledger rather than stored:
/// `amount_paid` is the sum of every payment, and the status follows the
/// balance. Pure, so it can be tested without a database.
pub fn payment_summary(
    total_price: f64,
    gift_card_redeemed: f64,
    amount_paid: f64,
) -> PaymentSummary {
    let amount_paid = round2(amount_paid);
    let balance_due = round2((total_price - gift_card_redeemed - amount_paid).max(0.0));
    let payment_status = if balance_due == 0.0 {
        "paid"
    } else if amount_paid == 0.0 {
        "unpaid"
    } else {
        "partial"
    }
    .to_string();

    PaymentSummary {
        payment_status,
        amount_paid,
        balance_due,
    }
}

/// Rejects a payment that is not positive or that would take the ledger past
/// what the invoice charges. Callers hold the invoice row locked (`FOR
/// UPDATE`), so two concurrent payments serialize on this check.
pub fn validate_payment_amount(
    amount: f64,
    total_price: f64,
    gift_card_redeemed: f64,
    amount_paid: f64,
) -> Result<(), AppError> {
    if !amount.is_finite() || round2(amount) <= 0.0 {
        return Err(AppError::BadRequest(
            "a payment has to be greater than zero".to_string(),
        ));
    }

    let summary = payment_summary(total_price, gift_card_redeemed, amount_paid);
    // Rounded to fils first: float sums of two-decimal figures can sit an
    // epsilon above or below the true value.
    if round2(amount) - summary.balance_due > 1e-9 {
        return Err(AppError::BadRequest(
            "this payment is more than the invoice's remaining balance".to_string(),
        ));
    }

    Ok(())
}

/// The ledger stores two decimals (NUMERIC(10, 2)); an amount with finer
/// precision would be validated at one value and stored at another.
pub(crate) fn is_whole_cents(amount: f64) -> bool {
    (amount * 100.0 - (amount * 100.0).round()).abs() <= 1e-6
}

/// Adds up the payments taken at one collection, refusing any that could not
/// be stored exactly as entered. Pure, so it can be tested without a database.
fn collection_payments_total(payments: &[CreatePaymentInput]) -> Result<f64, AppError> {
    for payment in payments {
        if !payment.amount.is_finite() || round2(payment.amount) <= 0.0 {
            return Err(AppError::BadRequest(
                "a payment has to be greater than zero".to_string(),
            ));
        }
        if !is_whole_cents(payment.amount) {
            return Err(AppError::BadRequest(
                "a payment can have at most two decimal places".to_string(),
            ));
        }
    }
    Ok(round2(payments.iter().map(|payment| payment.amount).sum()))
}

/// Records the payments taken while handing goods over — one ledger row per
/// method the customer used — and returns their total. Together they may not
/// exceed the balance. The caller must hold the invoice row locked.
pub(crate) async fn record_collection_payments(
    state: &AppState,
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    order_id: Option<Uuid>,
    payments: &[CreatePaymentInput],
    branch_id: Option<Uuid>,
    actor: &str,
) -> Result<f64, AppError> {
    let total = collection_payments_total(payments)?;
    if payments.is_empty() {
        return Ok(total);
    }
    let balance = returns_repository::settlement(tx, invoice_id).await?;
    validate_payment_amount(
        total,
        balance.net_total,
        balance.net_gift_card_redeemed,
        balance.net_amount_paid,
    )?;
    // One handover goes through one drawer, however many methods it is split over.
    let branch =
        crate::features::branch_closing::money_branch(state, tx, invoice_id, branch_id).await?;
    for payment in payments {
        repository::insert_payment(
            tx,
            invoice_id,
            order_id,
            payment.amount,
            Some(payment.payment_type.as_str()),
            branch,
            actor,
        )
        .await?;
    }
    Ok(total)
}

/// Rejects an edit whose rebuilt total no longer covers the money already
/// taken: the ledger survives a rebuild untouched, so shrinking the lines
/// below it would leave the invoice overpaid. Pure, so it can be tested
/// without a database.
fn validate_kept_payments(paid: f64, total: f64, redeemed: f64) -> Result<(), AppError> {
    if round2(paid) - round2(total - redeemed) > 1e-9 {
        return Err(AppError::BadRequest(format!(
            "the {} already paid covers more than the edited total of {}",
            format!("{:.2}", round2(paid)),
            format!("{:.2}", round2(total - redeemed)),
        )));
    }

    Ok(())
}

/// A till payment: money taken without collecting anything — an extra advance
/// now, or the remainder after every order was already collected. When taken
/// at a pickup, `order_id` attributes it there, and must belong to this
/// invoice.
pub async fn record_payment(
    state: &AppState,
    invoice_id: Uuid,
    input: RecordPaymentInput,
    actor: &str,
) -> Result<RecordedPayment, AppError> {
    use crate::idempotency::{request_hash, verify_request_hash};

    let hash = request_hash("invoice.payment.v1", invoice_id, &input);
    let mut tx = state.db().begin().await?;
    repository::lock_invoice(&mut tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;

    // Replay before checking today's balance or order eligibility: the first
    // attempt may have settled the invoice, or the order may now be closed.
    let previous =
        repository::previous_payment_request(&mut tx, invoice_id, input.request_id).await?;
    let is_replay = previous.is_some();
    let payment = if let Some((payment, stored)) = previous {
        verify_request_hash(&stored, &hash)?;
        payment
    } else {
        if repository::payment_request_was_removed(&mut tx, invoice_id, input.request_id).await? {
            return Err(AppError::Conflict(
                "this payment was removed by a manager and cannot be recorded again".into(),
            ));
        }
        if let Some(order_id) = input.order_id {
            if !repository::order_belongs_to_invoice(&mut tx, order_id, invoice_id).await? {
                return Err(AppError::NotFound(format!(
                    "order {order_id} not found on invoice {invoice_id}"
                )));
            }
            crate::features::returns::service::ensure_order_active(&mut tx, order_id).await?;
        }
        let balance = returns_repository::settlement(&mut tx, invoice_id).await?;
        validate_payment_amount(
            input.amount,
            balance.net_total,
            balance.net_gift_card_redeemed,
            balance.net_amount_paid,
        )?;
        let branch = crate::features::branch_closing::money_branch(
            state,
            &mut tx,
            invoice_id,
            input.branch_id,
        )
        .await?;
        repository::insert_requested_payment(&mut tx, invoice_id, &input, branch, &hash, actor)
            .await?
    };

    // Use persisted cents for both first writes and replays. The original
    // payment is returned alongside the current, transaction-consistent balance.
    let balance = returns_repository::settlement(&mut tx, invoice_id).await?;
    let summary = PaymentSummary {
        payment_status: balance.payment_status,
        amount_paid: balance.amount_paid,
        balance_due: balance.balance_due,
    };
    tx.commit().await?;
    if !is_replay {
        tracing::info!(
            invoice_id = %invoice_id,
            amount = payment.amount,
            payment_type = input.payment_type.as_str(),
            "payment recorded"
        );
    }
    Ok(RecordedPayment { payment, summary })
}

/// The reason a manager gives for changing a payment. Kept in the audit
/// trail, so it has to say something.
fn correction_reason(reason: &str) -> Result<&str, AppError> {
    let reason = reason.trim();
    if reason.is_empty() || reason.chars().count() > 1000 {
        return Err(AppError::BadRequest(
            "give a reason for changing this payment (up to 1000 characters)".into(),
        ));
    }
    Ok(reason)
}

/// Locks the invoice and the payment a correction targets, refusing invoices
/// with returns or refunds: those were settled against the payments as they
/// stood, and rewriting the payments under them would unbalance the refund.
async fn lock_payment_for_correction(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    payment_id: Uuid,
) -> Result<(super::types::InvoicePayment, Option<Uuid>), AppError> {
    repository::lock_invoice(tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;
    if returns_repository::has_adjustments(tx, invoice_id).await? {
        return Err(AppError::BadRequest(
            "payments on an invoice with returns or refunds cannot be changed".into(),
        ));
    }
    repository::lock_payment(tx, invoice_id, payment_id)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(format!(
                "payment {payment_id} not found on invoice {invoice_id}"
            ))
        })
}

/// The balance after a correction. A correction may leave money owing — the
/// customer really did pay less than was entered, and the remainder is taken
/// as an ordinary till payment — but it may never leave the invoice paid
/// beyond what it charges.
async fn balance_after_correction(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<PaymentSummary, AppError> {
    let balance = returns_repository::settlement(tx, invoice_id).await?;
    if balance.refund_due > 0.0 {
        return Err(AppError::BadRequest(
            "the corrected payments would be more than the invoice's total".into(),
        ));
    }
    Ok(PaymentSummary {
        payment_status: balance.payment_status,
        amount_paid: balance.amount_paid,
        balance_due: balance.balance_due,
    })
}

/// A manager's correction of a recorded payment's amount, method or branch. The
/// row is updated in place and its previous values go to the audit trail.
pub async fn correct_payment(
    state: &AppState,
    invoice_id: Uuid,
    payment_id: Uuid,
    input: CorrectPaymentInput,
    actor: &str,
) -> Result<CorrectedPayment, AppError> {
    let reason = correction_reason(&input.reason)?;
    if let Some(amount) = input.amount {
        if !amount.is_finite() || round2(amount) <= 0.0 {
            return Err(AppError::BadRequest(
                "a payment has to be greater than zero".to_string(),
            ));
        }
    }

    let mut tx = state.db().begin().await?;
    let (before, _) = lock_payment_for_correction(&mut tx, invoice_id, payment_id).await?;
    let amount = input.amount.map(round2).unwrap_or(before.amount);
    let payment_type = input
        .payment_type
        .map(|kind| kind.as_str().to_string())
        .or_else(|| before.payment_type.clone());
    if let Some(branch) = input.branch_id {
        validate_money_branch(&mut tx, invoice_id, branch).await?;
    }
    let branch_id = input.branch_id.or(before.branch_id);
    if (amount - before.amount).abs() < 1e-9
        && payment_type == before.payment_type
        && branch_id == before.branch_id
    {
        return Err(AppError::BadRequest(
            "the correction does not change the payment".into(),
        ));
    }

    let after = repository::update_payment(
        &mut tx,
        payment_id,
        amount,
        payment_type.as_deref(),
        branch_id,
    )
    .await?;
    let summary = balance_after_correction(&mut tx, invoice_id).await?;
    repository::insert_payment_correction(
        &mut tx,
        invoice_id,
        &before,
        Some(&after),
        None,
        reason,
        actor,
    )
    .await?;
    tx.commit().await?;

    tracing::info!(
        invoice_id = %invoice_id,
        payment_id = %payment_id,
        amount_before = before.amount,
        amount_after = after.amount,
        "payment corrected"
    );
    Ok(CorrectedPayment {
        payment: Some(after),
        summary,
    })
}

/// A manager's removal of a payment recorded by mistake. The row is deleted
/// and kept, with its idempotency key, in the audit trail.
pub async fn remove_payment(
    state: &AppState,
    invoice_id: Uuid,
    payment_id: Uuid,
    input: RemovePaymentInput,
    actor: &str,
) -> Result<CorrectedPayment, AppError> {
    let reason = correction_reason(&input.reason)?;
    let mut tx = state.db().begin().await?;
    let (before, request_id) = lock_payment_for_correction(&mut tx, invoice_id, payment_id).await?;
    repository::delete_payment(&mut tx, payment_id).await?;
    let summary = balance_after_correction(&mut tx, invoice_id).await?;
    repository::insert_payment_correction(
        &mut tx, invoice_id, &before, None, request_id, reason, actor,
    )
    .await?;
    tx.commit().await?;

    tracing::info!(
        invoice_id = %invoice_id,
        payment_id = %payment_id,
        amount = before.amount,
        "payment removed"
    );
    Ok(CorrectedPayment {
        payment: None,
        summary,
    })
}

/// Marks every order on the invoice collected and settles the remaining
/// balance in one action — the whole-invoice counterpart to
/// features::orders::collect_order, for when everything is collected (and
/// paid) at once. The payments must add up to exactly the remaining balance,
/// so there are none when nothing is left to pay.
pub async fn collect_invoice(
    state: &AppState,
    invoice_id: Uuid,
    payments: &[CreatePaymentInput],
    branch_id: Option<Uuid>,
    actor: &str,
) -> Result<CollectedInvoice, AppError> {
    let mut tx = state.db().begin().await?;

    repository::lock_invoice(&mut tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;

    repository::mark_orders_collected(&mut tx, invoice_id).await?;

    let balance = returns_repository::settlement(&mut tx, invoice_id).await?;
    let summary = PaymentSummary {
        payment_status: balance.payment_status,
        amount_paid: balance.amount_paid,
        balance_due: balance.balance_due,
    };

    if summary.balance_due <= 0.0 && !payments.is_empty() {
        return Err(AppError::BadRequest(
            "this invoice is already fully paid".to_string(),
        ));
    }
    if (collection_payments_total(payments)? - summary.balance_due).abs() > 1e-9 {
        return Err(AppError::BadRequest(format!(
            "the payments have to add up to the remaining balance of {:.2}",
            summary.balance_due,
        )));
    }
    record_collection_payments(state, &mut tx, invoice_id, None, payments, branch_id, actor)
        .await?;
    let payment_method = repository::latest_payment_method(&mut tx, invoice_id).await?;

    tx.commit().await?;

    let summary = PaymentSummary {
        payment_status: "paid".into(),
        amount_paid: round2(balance.amount_paid + summary.balance_due),
        balance_due: 0.0,
    };

    tracing::info!(
        invoice_id = %invoice_id,
        amount_paid = summary.amount_paid,
        "invoice collected"
    );

    Ok(CollectedInvoice {
        id: invoice_id,
        payment_status: summary.payment_status,
        amount_paid: summary.amount_paid,
        balance_due: summary.balance_due,
        payment_method,
        collected: true,
    })
}

// Matches the frontend's invoice summary. Line prices are entered gross —
// VAT included — so the stored total is (gross - discount), with VAT
// extracted from the discounted gross rather than added on top.

fn round2(value: f64) -> f64 {
    // The trailing `+ 0.0` normalizes negative zero: std's `Sum` for floats
    // folds from `-0.0` (the true additive identity), so summing an empty list
    // of lines yields `-0.0` and would serialize as `-0.0` in the response.
    (value * 100.0).round() / 100.0 + 0.0
}

// Unlike an order, whose price is the whole line, a product line is priced per
// unit and multiplied out.
fn product_line_total(line: &CreateProductLineInput) -> f64 {
    line.share_total
        .unwrap_or_else(|| round2(line.quantity * line.unit_price))
}

// A direct material sale is priced for the whole quantity. The unit price is
// kept for the record only, so multiplying it back out can miss the total.
fn material_unit_price(line: &CreateMaterialLineInput) -> f64 {
    round2(line.line_total / line.quantity)
}

/// Creation snapshots the tax split calculated here. Reads use this function
/// for line/discount summaries but retain the saved taxable and VAT amounts.
pub struct Breakdown {
    pub subtotal: f64,
    pub discount_amount: f64,
    pub taxable: f64,
    pub vat: f64,
    pub gift_card_sales: f64,
    pub total: f64,
}

/// Merchandise and single-purpose voucher funding include VAT. Discounts reach
/// merchandise only. Prepaid value is excluded from the new VAT base.
///
/// The discount comes off the gross (what the customer was actually quoted),
/// and VAT is extracted from the discounted gross: net is the gross deflated
/// by the rate, and VAT is the remainder. Computing VAT as the remainder —
/// rather than rounding `net * rate` — is what makes the printed document add
/// up: a reader checking taxable + VAT against the discounted gross gets the
/// number printed beside it, to the fils.
fn breakdown(
    taxable_gross: f64,
    gift_card_sales: f64,
    discount: f64,
    discount_unit: DiscountUnit,
    service_charges: f64,
    vat_rate: f64,
    prepaid_amount: f64,
) -> Breakdown {
    let subtotal = round2(taxable_gross);

    let discount_amount = round2(match discount_unit {
        DiscountUnit::Amount => discount,
        DiscountUnit::Percent => taxable_gross * discount / 100.0,
    })
    // A discount bigger than the sale doesn't turn into a refund.
    .min(subtotal);

    // VAT-inclusive service charges are added after merchandise discounts.
    let gross = round2(subtotal - discount_amount + round2(service_charges));
    let gift_card_sales = round2(gift_card_sales);
    let total = round2(gross + gift_card_sales);
    let new_taxable_gross = round2((total - prepaid_amount).max(0.0));
    let taxable = round2(new_taxable_gross / (1.0 + vat_rate));
    let vat = round2(new_taxable_gross - taxable);

    Breakdown {
        subtotal,
        discount_amount,
        taxable,
        vat,
        gift_card_sales,
        total,
    }
}

/// What an invoice comes to. `total` is the gross amount charged with VAT
/// included; `redeemed` is gift card tender applied against it, kept separate
/// so `total_price` keeps meaning "what this sale was worth" regardless of how
/// it was paid for.
struct InvoiceTotals {
    taxable: f64,
    vat: f64,
    total: f64,
    redeemed: f64,
    urgent_charge: f64,
}

/// Resolve delivery once per invoice; unchanged delivery invoices retain their snapshot.
fn resolve_delivery_charge(
    input: &mut CreateInvoiceInput,
    configured: Option<f64>,
    saved: Option<&repository::LockedInvoice>,
) -> Result<(), AppError> {
    input.delivery_charge = if input.collection_method.as_str() == "pickup" {
        0.0
    } else if let Some(saved) = saved.filter(|saved| saved.collection_method == "delivery") {
        saved.delivery_charge
    } else {
        configured
            .ok_or_else(|| AppError::BadRequest("delivery pricing is not configured".into()))?
    };
    if input.collection_method.as_str() == "delivery"
        && input.expected_delivery_charge != Some(input.delivery_charge)
    {
        return Err(AppError::Conflict(
            "delivery pricing changed; reload pricing and review the total".into(),
        ));
    }
    Ok(())
}

/// Price lines and service charges using the applicable VAT rate and prepaid amount.
fn compute_totals(input: &CreateInvoiceInput, vat_rate: f64, prepaid_amount: f64) -> InvoiceTotals {
    let urgent_charge = round2(
        input
            .customers
            .iter()
            .flat_map(|customer| &customer.orders)
            .map(|order| round2(order.urgent_charge))
            .sum(),
    );
    let order_subtotal: f64 = input
        .customers
        .iter()
        .flat_map(|customer| &customer.orders)
        .map(|order| order.price)
        .sum();

    let product_subtotal: f64 = input.products.iter().map(product_line_total).sum();

    // Bahrain single-purpose vouchers are taxed at issue, at face value.
    // Discounts continue to apply only to merchandise, not voucher funding.
    let gift_card_sales: f64 = input.gift_cards.iter().map(|card| card.amount).sum();

    let redeemed = round2(input.gift_card_redemptions.iter().map(|r| r.amount).sum());
    let totals = breakdown(
        order_subtotal
            + product_subtotal
            + input
                .materials
                .iter()
                .map(|line| line.line_total)
                .sum::<f64>(),
        gift_card_sales,
        input.discount,
        input.discount_unit,
        urgent_charge + input.delivery_charge,
        vat_rate,
        prepaid_amount,
    );

    InvoiceTotals {
        taxable: totals.taxable,
        vat: totals.vat,
        total: totals.total,
        urgent_charge,
        redeemed,
    }
}

// One entry for each fixed design slot; identity always includes the category.
fn selected_designs(order: &CreateOrderInput) -> [(&str, Option<&str>); 7] {
    [
        ("thob_type", order.thobe_type.as_deref()),
        ("front_pocket", order.f_pocket.as_deref()),
        ("side_pocket", order.s_pocket.as_deref()),
        ("neck", order.collar.as_deref()),
        ("sleeve", order.sleeve.as_deref()),
        ("patti", order.patti.as_deref()),
        ("emd", order.emd.as_deref()),
    ]
}

fn validate_expected_vat(expected: f64, applicable: f64) -> Result<(), AppError> {
    if !expected.is_finite() || expected != applicable {
        return Err(AppError::Conflict(
            "VAT rate has changed. Refresh pricing and review the invoice before saving.".into(),
        ));
    }
    Ok(())
}

fn same_order_pricing(order: &CreateOrderInput, old: &super::types::SavedOrderPricing) -> bool {
    let normalized = |value: &Option<String>| value.as_deref().unwrap_or("").to_string();
    order.material_source.as_str() == old.material_source
        && order.material_id == old.material_id
        && order.material_amount == old.material_amount
        && order.is_urgent == old.is_urgent
        && order
            .customer_material_base_price
            .is_none_or(|base| base == old.base_price)
        && normalized(&order.thobe_type) == normalized(&old.thobe_type)
        && normalized(&order.f_pocket) == normalized(&old.f_pocket)
        && normalized(&order.s_pocket) == normalized(&old.s_pocket)
        && normalized(&order.collar) == normalized(&old.collar)
        && normalized(&order.sleeve) == normalized(&old.sleeve)
        && normalized(&order.patti) == normalized(&old.patti)
        && normalized(&order.emd) == normalized(&old.emd)
}

fn validate_original_ids(
    input: &CreateInvoiceInput,
    orders: &HashMap<Uuid, super::types::SavedOrderPricing>,
    items: &HashMap<Uuid, String>,
) -> Result<(), AppError> {
    let mut seen = HashSet::new();
    for id in input
        .customers
        .iter()
        .flat_map(|customer| &customer.orders)
        .filter_map(|order| order.original_order_id)
    {
        if !orders.contains_key(&id) || !seen.insert(id) {
            return Err(AppError::BadRequest(
                "original order must belong to this invoice and occur only once".into(),
            ));
        }
    }
    for (id, kind) in input
        .products
        .iter()
        .filter_map(|line| line.original_item_id.map(|id| (id, "product")))
        .chain(
            input
                .materials
                .iter()
                .filter_map(|line| line.original_item_id.map(|id| (id, "material"))),
        )
    {
        if items.get(&id).map(String::as_str) != Some(kind) || !seen.insert(id) {
            return Err(AppError::BadRequest("original item must belong to this invoice, match its line kind, and occur only once".into()));
        }
    }
    Ok(())
}

/// The saved prices an edit keeps: an unchanged order sold outside a package,
/// before and after.
fn retained_pricing<'a>(
    order: &CreateOrderInput,
    saved: &'a HashMap<Uuid, super::types::SavedOrderPricing>,
) -> Option<&'a super::types::SavedOrderPricing> {
    order
        .original_order_id
        .and_then(|id| saved.get(&id))
        .filter(|old| {
            order.package_key.is_none()
                && old.invoice_package_id.is_none()
                && same_order_pricing(order, old)
        })
}

/// Price new or changed orders from the catalog; unknown fabric must retain saved pricing.
fn price_order(
    order: &mut CreateOrderInput,
    materials: &HashMap<Uuid, Option<(f64, f64, f64)>>,
    designs: &HashMap<(String, String), f64>,
    customer_material_base_price: Option<f64>,
) -> Result<(), AppError> {
    use crate::features::pricing::service::{tier_price, validate_amount};
    validate_order(order)?;
    let base = match order.material_source {
        MaterialSource::Shop => {
            let id = order.material_id.expect("validated material id");
            let prices = materials
                .get(&id)
                .ok_or_else(|| AppError::BadRequest(format!("no material with id {id}")))?;
            match *prices {
                Some((junior, normal, large)) => {
                    tier_price(order.material_amount, junior, normal, large)
                }
                // A package's price covers its fabric, and an "Any fabric"
                // package admits one with no catalog price: it only weighs
                // nothing when the package price is split.
                None if order.package_key.is_some() => 0.0,
                None => {
                    return Err(AppError::BadRequest(
                        "configure all three prices for this material before invoicing it".into(),
                    ));
                }
            }
        }
        MaterialSource::Customer => {
            let base = order
                .customer_material_base_price
                .or(customer_material_base_price)
                .ok_or_else(|| {
                    AppError::BadRequest("enter a tailoring price for the customer material".into())
                })?;
            if base <= 0.0 {
                return Err(AppError::BadRequest(
                    "the customer-material tailoring price must be greater than zero".into(),
                ));
            }
            base
        }
        MaterialSource::Unknown => {
            return Err(AppError::BadRequest(
                "choose the actual material before changing an unknown-material order's fabric or pricing".into(),
            ));
        }
    };
    validate_amount(base)?;
    let mut surcharge = 0.0;
    for (category, slug) in selected_designs(order) {
        if let Some(slug) = slug.filter(|slug| !slug.is_empty()) {
            surcharge += designs
                .get(&(category.to_string(), slug.to_string()))
                .ok_or_else(|| {
                    AppError::BadRequest(format!("unknown {category} design option: {slug}"))
                })?;
        }
    }
    order.base_price = base;
    order.price = round2(base + surcharge);
    validate_amount(order.price)?;
    Ok(())
}

// Batch-load just the materials and category/slug pairs this invoice needs.
// Final prices are resolved once, before totals, payment checks and writes.
async fn resolve_order_prices(
    tx: &mut sqlx::PgTransaction<'_>,
    input: &mut CreateInvoiceInput,
    urgent_rule: Option<crate::features::pricing::types::UrgentChargeRule>,
    customer_material_base_price: Option<f64>,
    saved: &HashMap<Uuid, super::types::SavedOrderPricing>,
) -> Result<(), AppError> {
    for order in input
        .customers
        .iter_mut()
        .flat_map(|customer| &mut customer.orders)
    {
        if let Some(old) = retained_pricing(order, saved) {
            order.base_price = old.base_price;
            order.price = old.price;
            order.urgent_charge = old.urgent_charge;
        }
    }
    let orders: Vec<&CreateOrderInput> = input
        .customers
        .iter()
        .flat_map(|customer| &customer.orders)
        .filter(|order| retained_pricing(order, saved).is_none())
        .collect();
    if orders.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = orders
        .iter()
        .filter_map(|order| order.material_id)
        .collect();
    // The colour's own price, else its fabric family's — the same rule the
    // inventory list shows.
    let materials = crate::features::materials::repository::effective_prices(tx, &ids).await?;
    let pairs: HashSet<_> = orders
        .iter()
        .flat_map(|order| selected_designs(order))
        .filter_map(|(category, slug)| {
            slug.filter(|s| !s.is_empty())
                .map(|s| (category.to_string(), s.to_string()))
        })
        .collect();
    let categories: Vec<String> = pairs.iter().map(|(c, _)| c.clone()).collect();
    let slugs: Vec<String> = pairs.iter().map(|(_, s)| s.clone()).collect();
    let design_rows = sqlx::query!(
        r#"SELECT category, slug, cost::float8 AS "cost!" FROM design_options
        WHERE (category, slug) IN (SELECT * FROM UNNEST($1::text[], $2::text[]))"#,
        &categories,
        &slugs,
    )
    .fetch_all(&mut **tx)
    .await?;
    let designs: HashMap<_, _> = design_rows
        .into_iter()
        .map(|row| ((row.category, row.slug), row.cost))
        .collect();
    for order in input
        .customers
        .iter_mut()
        .flat_map(|customer| &mut customer.orders)
    {
        if retained_pricing(order, saved).is_some() {
            continue;
        }
        price_order(order, &materials, &designs, customer_material_base_price)?;
        // A packaged garment is repriced to weigh its share again, but an
        // unchanged one keeps the urgent charge it was sold with.
        let kept_urgent = order
            .original_order_id
            .and_then(|id| saved.get(&id))
            .filter(|old| {
                order.package_key.is_some()
                    && old.invoice_package_id.is_some()
                    && same_order_pricing(order, old)
            });
        order.urgent_charge = match kept_urgent {
            Some(old) => old.urgent_charge,
            None => crate::features::pricing::service::urgent_charge(
                order.price,
                order.is_urgent,
                urgent_rule,
            )?,
        };
    }
    Ok(())
}

/// Validate quantities and mutually exclusive details for each material source.
fn validate_order(order: &CreateOrderInput) -> Result<(), AppError> {
    if order.material_amount < 0.01
        || crate::features::pricing::service::validate_amount(order.material_amount).is_err()
    {
        return Err(AppError::BadRequest(
            "material quantity must be at least 0.01 with at most two decimal places".into(),
        ));
    }
    if !order.price.is_finite() || order.price < 0.0 {
        return Err(AppError::BadRequest(
            "an order price cannot be negative".into(),
        ));
    }
    if order.customer_material_base_price.is_some()
        && order.material_source != MaterialSource::Customer
    {
        return Err(AppError::BadRequest(
            "a tailoring price applies only to customer material".into(),
        ));
    }
    match order.material_source {
        MaterialSource::Shop
            if order.material_id.is_some() && order.material_location_id.is_some() && order.customer_material_description.is_none() =>
        {
            Ok(())
        }
        MaterialSource::Customer
            if order.material_id.is_none() && order.material_location_id.is_none()
                && order
                    .customer_material_description
                    .as_deref()
                    .is_some_and(|description| !description.trim().is_empty()) =>
        {
            Ok(())
        }
        MaterialSource::Unknown
            if order.original_order_id.is_some() && order.material_id.is_none()
                && order.material_location_id.is_none() && order.customer_material_description.is_none() =>
        {
            Ok(())
        }
        _ => Err(AppError::BadRequest(
            "shop material needs a materialId and materialLocationId; customer material needs only a fabric description; unknown material is only retained on an unchanged existing order"
                .into(),
        )),
    }
}

// Preserve historical choices, including retired branches, while validating
// newly selected issuing and collection locations: both must be active
// locations that receive orders. `receiving` only picks which stored column
// counts as the invoice's historical choice.
async fn validate_invoice_locations(
    tx: &mut sqlx::PgTransaction<'_>,
    input: &CreateInvoiceInput,
    invoice_id: Option<Uuid>,
) -> Result<(), AppError> {
    for (location_id, receiving) in [(input.issuing_branch_id, false), (input.branch_id, true)] {
        let Some(location_id) = location_id else {
            continue;
        };
        if !repository::invoice_location_usable(tx, location_id, receiving, invoice_id).await? {
            return Err(AppError::BadRequest(if receiving {
                "choose an active collection branch".into()
            } else {
                "choose an active issuing branch that receives orders".into()
            }));
        }
    }
    Ok(())
}

/// A payment or refund can be handled at any active branch that serves
/// customers, or at the invoice's own even after that one has retired.
pub(crate) async fn validate_money_branch(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    branch_id: Uuid,
) -> Result<(), AppError> {
    if repository::invoice_location_usable(tx, branch_id, false, Some(invoice_id)).await? {
        Ok(())
    } else {
        Err(AppError::BadRequest(
            "choose an active branch that receives orders for this payment".into(),
        ))
    }
}

fn normalize_fulfilment(input: &mut CreateInvoiceInput) {
    if matches!(
        input.collection_method,
        super::types::CollectionMethod::Delivery
    ) {
        input.branch_id = None;
    }
}

/// Reject inconsistent invoice lines, urgency, repeated cards, and excess tender.
/// This checks structure and totals; persisted card provenance is resolved when writing.
/// An order cut from several materials is saved as one order per material,
/// tied by `design_group`: they are one garment design, so every order of a
/// group belongs to the same customer block and has the same design slots.
fn validate_design_groups(input: &CreateInvoiceInput) -> Result<(), AppError> {
    let mut groups: HashMap<Uuid, (usize, &CreateOrderInput)> = HashMap::new();
    for (block, customer) in input.customers.iter().enumerate() {
        for order in &customer.orders {
            let Some(group) = order.design_group else {
                continue;
            };
            let Some(&(first_block, first)) = groups.get(&group) else {
                groups.insert(group, (block, order));
                continue;
            };
            if first_block != block {
                return Err(AppError::BadRequest(
                    "the materials of one order must belong to the same customer".to_string(),
                ));
            }
            // An absent slot and an empty one both mean "no option", as
            // pricing reads them (same_order_pricing, price_order).
            let designs = |order: &CreateOrderInput| {
                [
                    &order.thobe_type,
                    &order.f_pocket,
                    &order.s_pocket,
                    &order.collar,
                    &order.sleeve,
                    &order.patti,
                    &order.emd,
                ]
                .map(|slot| slot.as_deref().unwrap_or("").to_string())
            };
            if designs(first) != designs(order) {
                return Err(AppError::BadRequest(
                    "the materials of one order must share its designs".to_string(),
                ));
            }
        }
    }
    Ok(())
}

fn validate(input: &CreateInvoiceInput) -> Result<(), AppError> {
    let has_urgent_orders = input
        .customers
        .iter()
        .flat_map(|customer| &customer.orders)
        .any(|order| order.is_urgent);
    if has_urgent_orders && input.target_date.is_none() {
        return Err(AppError::BadRequest(
            "urgent orders need a target date".to_string(),
        ));
    }
    let has_orders = input
        .customers
        .iter()
        .any(|customer| !customer.orders.is_empty());

    if !has_orders
        && input.products.is_empty()
        && input.gift_cards.is_empty()
        && input.materials.is_empty()
    {
        return Err(AppError::BadRequest(
            "an invoice needs at least one order, material, product, or gift card".to_string(),
        ));
    }

    validate_design_groups(input)?;

    for payment in &input.payments {
        if round2(payment.amount) <= 0.0 {
            return Err(AppError::BadRequest(
                "a payment has to be greater than zero".to_string(),
            ));
        }
    }

    let mut new_customers = HashMap::new();
    let mut existing_customers: HashMap<Uuid, Vec<(usize, &CreateMeasurementInput)>> =
        HashMap::new();
    for (index, customer) in input.customers.iter().enumerate() {
        let number = index + 1;
        match (&customer.existing_customer_id, &customer.new_customer) {
            (Some(_), Some(_)) | (None, None) => {
                return Err(AppError::BadRequest(
                    "each invoice customer needs exactly one of existingCustomerId or newCustomer"
                        .to_string(),
                ));
            }
            (None, Some(new_customer)) => {
                let identity =
                    normalize_customer_identity(&new_customer.name, &new_customer.mobile_no)?;
                if let Some(first) = new_customers.insert(identity, number) {
                    return Err(AppError::BadRequest(format!(
                        "customer {number} repeats customer {first}; add their orders to customer {first} instead"
                    )));
                }
            }
            (Some(id), None) => {
                let measurements = existing_customers.entry(*id).or_default();
                if let Some((first, _)) = measurements.iter().find(|(_, measurement)| {
                    measurement_values_equal(measurement, &customer.measurement)
                }) {
                    return Err(AppError::BadRequest(format!(
                        "customer {number} repeats customer {first} with the same measurements; add their orders to customer {first} instead"
                    )));
                }
                measurements.push((number, &customer.measurement));
            }
        }

        // A customer block exists to carry orders and a measurement snapshot;
        // an empty one would write a measurement nothing references.
        if customer.orders.is_empty() {
            return Err(AppError::BadRequest(
                "each invoice customer needs at least one order".to_string(),
            ));
        }

        validate_measurement(&customer.measurement)?;
        for order in &customer.orders {
            if !order.urgent_charge.is_finite()
                || (order.is_urgent && round2(order.urgent_charge) <= 0.0)
                || (!order.is_urgent && order.urgent_charge != 0.0)
            {
                return Err(AppError::BadRequest(
                    "each urgent order needs a positive extra charge; regular orders cannot have one".into(),
                ));
            }
            validate_order(order)?;
        }
    }

    for line in &input.products {
        if line.quantity <= 0.0 {
            return Err(AppError::BadRequest(
                "a product line needs a quantity greater than zero".to_string(),
            ));
        }

        if line.unit_price < 0.0 {
            return Err(AppError::BadRequest(
                "a product price cannot be negative".to_string(),
            ));
        }
    }

    for line in &input.materials {
        if !line.quantity.is_finite() || line.quantity < 0.01 {
            return Err(AppError::BadRequest(
                "a material line needs a quantity of at least 0.01".into(),
            ));
        }
        if !line.line_total.is_finite() || line.line_total < 0.0 {
            return Err(AppError::BadRequest(
                "a material price must be finite and nonnegative".into(),
            ));
        }
        // Stock and prices are stored at two decimal places. Reject excess
        // precision so saved totals and stock always match the submitted sale.
        if (round2(line.quantity) - line.quantity).abs() > 1e-9
            || (round2(line.line_total) - line.line_total).abs() > 1e-9
        {
            return Err(AppError::BadRequest(
                "material quantities and prices support at most two decimal places".into(),
            ));
        }
    }

    for card in &input.gift_cards {
        gift_cards_service::validate_amount(card.amount)?;
    }

    let mut redeemed_codes = HashSet::new();
    for redemption in &input.gift_card_redemptions {
        let code = gift_cards_service::normalize_code(&redemption.code)?;
        gift_cards_service::validate_amount(redemption.amount)?;

        if !redeemed_codes.insert(code) {
            return Err(AppError::BadRequest(
                "the same gift card cannot be applied twice to one invoice".to_string(),
            ));
        }
    }

    // Gift cards are tender, so they can settle an invoice but never overpay
    // it — the excess would be change the card can't give back.
    // Validation checks tender, not tax. Prepaid VAT is resolved server-side
    // from the cards' sale invoices when the redemptions are written.
    let totals = compute_totals(input, input.expected_vat_rate, 0.0);
    if totals.redeemed > totals.total {
        return Err(AppError::BadRequest(
            "gift cards cover more than the invoice total".to_string(),
        ));
    }

    // Up-front payments are capped the same way: the till can't take more
    // than the invoice charges.
    let paid: f64 = input.payments.iter().map(|payment| payment.amount).sum();
    if round2(paid) - round2(totals.total - totals.redeemed) > 1e-9 {
        return Err(AppError::BadRequest(
            "payments cover more than the invoice total".to_string(),
        ));
    }

    Ok(())
}

/// Takes the customer number counter before anything else when the invoice
/// adds a customer: see `customers_repository::lock_customer_numbers`.
async fn lock_customer_numbers_if_needed(
    tx: &mut sqlx::PgTransaction<'_>,
    input: &CreateInvoiceInput,
) -> Result<(), AppError> {
    if input.new_customer.is_some()
        || input
            .customers
            .iter()
            .any(|customer| customer.new_customer.is_some())
    {
        customers_repository::lock_customer_numbers(tx).await?;
    }
    Ok(())
}

async fn resolve_customer_id(
    tx: &mut sqlx::PgTransaction<'_>,
    customer: &InvoiceCustomerInput,
) -> Result<uuid::Uuid, AppError> {
    match (&customer.existing_customer_id, &customer.new_customer) {
        (Some(id), None) => Ok(*id),
        (None, Some(new_customer)) => insert_new_customer(tx, new_customer).await,
        // Already rejected by validate().
        _ => unreachable!("validated: exactly one of existing/new customer is set"),
    }
}

async fn insert_new_customer(
    tx: &mut sqlx::PgTransaction<'_>,
    new_customer: &NewCustomerInput,
) -> Result<uuid::Uuid, AppError> {
    let (name, mobile_no) =
        normalize_customer_identity(&new_customer.name, &new_customer.mobile_no)?;
    customers_repository::insert_customer(
        tx,
        &name,
        &mobile_no,
        true,
        new_customer.address.as_deref(),
        None,
    )
    .await
    .map_err(|error| match &error {
        sqlx::Error::Database(db_error) if db_error.code().as_deref() == Some("23505") => {
            AppError::Conflict(format!(
                "customer {name} with this phone number already exists; select Existing Customer instead"
            ))
        }
        _ => error.into(),
    })
}

/// Turns a buyer created with the invoice into its `customer_id`, before
/// anything reads it. Runs right after the customer number lock, so the new
/// row exists for the invoice insert (or header update) and its foreign key.
async fn resolve_new_buyer(
    tx: &mut sqlx::PgTransaction<'_>,
    input: &mut CreateInvoiceInput,
) -> Result<(), AppError> {
    let Some(new_customer) = input.new_customer.take() else {
        return Ok(());
    };
    if input.customer_id.is_some() {
        return Err(AppError::BadRequest(
            "the invoice buyer needs at most one of customerId or newCustomer".to_string(),
        ));
    }
    // A tailoring invoice reaches its customers through its customer blocks;
    // a buyer created beside them would be a hidden extra customer.
    if !input.customers.is_empty() {
        return Err(AppError::BadRequest(
            "newCustomer is only for an invoice without customer blocks".to_string(),
        ));
    }
    input.customer_id = Some(insert_new_customer(tx, &new_customer).await?);
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn tax_rate_changes_split_but_not_gross_total() {
        let zero = super::breakdown(
            110.0,
            50.0,
            10.0,
            super::DiscountUnit::Amount,
            10.0,
            0.0,
            0.0,
        );
        assert_eq!(zero.taxable, 160.0);
        assert_eq!(zero.vat, 0.0);
        assert_eq!(zero.total, 160.0);
        let fifteen = super::breakdown(
            110.0,
            50.0,
            10.0,
            super::DiscountUnit::Amount,
            10.0,
            0.15,
            0.0,
        );
        assert_eq!(fifteen.taxable, 139.13);
        assert_eq!(fifteen.vat, 20.87);
        assert_eq!(fifteen.total, zero.total);
    }

    #[test]
    fn a_design_group_treats_an_absent_slot_and_an_empty_one_alike() {
        let group = "018f0000-0000-7000-8000-000000000001";
        let order = |collar: serde_json::Value, sleeve: serde_json::Value| {
            serde_json::json!({
                "materialSource": "customer", "materialId": null,
                "customerMaterialDescription": "Linen", "materialAmount": 3.5,
                "productionLocationId": "018f0000-0000-7000-8000-000000000002",
                "thobeType": "saudi", "fPocket": null, "sPocket": null,
                "collar": collar, "sleeve": sleeve, "patti": null, "emd": null,
                "moreDetails": null, "designGroup": group,
            })
        };
        let input = |second: serde_json::Value| -> CreateInvoiceInput {
            serde_json::from_value(serde_json::json!({
                "expectedVatRate": 0.1, "discountUnit": "amount",
                "customers": [{
                    "newCustomer": { "name": "A", "mobileNo": "33112233", "address": "" },
                    "measurement": { "date": "2026-10-23", "type": "body", "fit": "medium" },
                    "orders": [order(serde_json::json!("round"), serde_json::Value::Null), second],
                }],
            }))
            .unwrap()
        };
        assert!(validate_design_groups(&input(order(
            serde_json::json!("round"),
            serde_json::json!("")
        )))
        .is_ok());
        assert!(matches!(
            validate_design_groups(&input(order(
                serde_json::json!("square"),
                serde_json::Value::Null
            ))),
            Err(AppError::BadRequest(message)) if message.contains("share its designs")
        ));
    }

    use super::*;

    fn input(json: serde_json::Value) -> CreateInvoiceInput {
        let mut resolved: CreateInvoiceInput = serde_json::from_value(json.clone()).unwrap();
        // Totals tests work with already-resolved internal prices. HTTP input
        // deliberately ignores these fields; price_order is tested separately.
        for (customer, raw) in resolved
            .customers
            .iter_mut()
            .zip(json["customers"].as_array().into_iter().flatten())
        {
            for (order, raw_order) in customer
                .orders
                .iter_mut()
                .zip(raw["orders"].as_array().into_iter().flatten())
            {
                order.price = raw_order["price"].as_f64().unwrap_or(0.0);
            }
        }
        resolved
    }

    fn order(price: f64) -> serde_json::Value {
        serde_json::json!({
            "materialId": "0197fdd2-6a67-7000-8000-000000000001",
            "materialAmount": 2.0,
            "productionLocationId": "0197fdd2-6a67-7000-8000-000000000005",
            "materialLocationId": "0197fdd2-6a67-7000-8000-000000000005",
            "price": price,
            "customerBasePrice": price,
        })
    }

    #[test]
    fn automatic_prices_ignore_client_totals_and_add_designs_once() {
        let mut raw = order(9999.0);
        raw["basePrice"] = serde_json::json!(9999);
        raw["collar"] = serde_json::json!("same");
        raw["sleeve"] = serde_json::json!("same");
        let mut garment: CreateOrderInput = serde_json::from_value(raw).unwrap();
        assert_eq!(garment.price, 0.0);
        assert_eq!(garment.base_price, 0.0);
        garment.material_amount = 4.01;
        let materials = HashMap::from([(garment.material_id.unwrap(), Some((10.0, 20.0, 30.0)))]);
        let designs = HashMap::from([
            (("neck".into(), "same".into()), 2.25),
            (("sleeve".into(), "same".into()), 3.5),
        ]);
        price_order(&mut garment, &materials, &designs, None).unwrap();
        assert_eq!(garment.base_price, 30.0);
        assert_eq!(garment.price, 35.75);
        price_order(&mut garment, &materials, &designs, None).unwrap();
        assert_eq!(garment.price, 35.75);
    }

    #[test]
    fn a_package_thobe_can_use_an_unpriced_fabric() {
        let mut garment: CreateOrderInput = serde_json::from_value(order(0.0)).unwrap();
        let materials = HashMap::from([(garment.material_id.unwrap(), None)]);
        assert!(price_order(&mut garment, &materials, &HashMap::new(), None).is_err());
        garment.package_key = Some("a".into());
        price_order(&mut garment, &materials, &HashMap::new(), None).unwrap();
        assert_eq!((garment.base_price, garment.price), (0.0, 0.0));
    }

    #[test]
    fn customer_fabric_uses_the_fixed_base_and_ignores_client_prices() {
        let mut raw = order(9999.0);
        raw["materialSource"] = serde_json::json!("customer");
        raw["materialLocationId"] = serde_json::Value::Null;
        raw["materialId"] = serde_json::Value::Null;
        raw["customerMaterialDescription"] = serde_json::json!("White linen");
        raw["customerBasePrice"] = serde_json::json!(9999.0);
        raw["emd"] = serde_json::json!("6");
        let mut garment = serde_json::from_value(raw.clone()).unwrap();
        let designs = HashMap::from([(("emd".into(), "6".into()), 2.5)]);
        price_order(&mut garment, &HashMap::new(), &designs, Some(15.0)).unwrap();
        assert_eq!(garment.base_price, 15.0);
        assert_eq!(garment.price, 17.5);
        garment.material_amount = 5.0;
        price_order(&mut garment, &HashMap::new(), &designs, Some(15.0)).unwrap();
        assert_eq!(garment.price, 17.5);
        raw["customerBasePrice"] = serde_json::Value::Null;
        assert!(price_order(
            &mut serde_json::from_value(raw).unwrap(),
            &HashMap::new(),
            &designs,
            None
        )
        .is_err());
    }

    #[test]
    fn staff_can_set_the_customer_fabric_tailoring_price() {
        let mut raw = order(9999.0);
        raw["materialSource"] = serde_json::json!("customer");
        raw["materialLocationId"] = serde_json::Value::Null;
        raw["materialId"] = serde_json::Value::Null;
        raw["customerMaterialDescription"] = serde_json::json!("White linen");
        raw["customerMaterialBasePrice"] = serde_json::json!(22.5);
        raw["emd"] = serde_json::json!("6");
        let designs = HashMap::from([(("emd".into(), "6".into()), 2.5)]);
        // The agreed price wins over the configured default, and works without one.
        for default in [Some(15.0), None] {
            let mut garment: CreateOrderInput = serde_json::from_value(raw.clone()).unwrap();
            price_order(&mut garment, &HashMap::new(), &designs, default).unwrap();
            assert_eq!(garment.base_price, 22.5);
            assert_eq!(garment.price, 25.0);
        }
        for invalid in [0.0, -1.0, 1.005] {
            raw["customerMaterialBasePrice"] = serde_json::json!(invalid);
            let mut garment: CreateOrderInput = serde_json::from_value(raw.clone()).unwrap();
            assert!(
                price_order(&mut garment, &HashMap::new(), &designs, Some(15.0)).is_err(),
                "{invalid}"
            );
        }
        // Shop fabric is priced from the catalog; a tailoring price is a contradiction.
        let mut shop = order(9999.0);
        shop["customerMaterialBasePrice"] = serde_json::json!(22.5);
        let shop: CreateOrderInput = serde_json::from_value(shop).unwrap();
        assert!(validate_order(&shop).is_err());
    }

    #[test]
    fn a_changed_tailoring_price_reprices_a_saved_customer_order() {
        let mut raw = order(0.0);
        raw["materialSource"] = serde_json::json!("customer");
        raw["materialLocationId"] = serde_json::Value::Null;
        raw["materialId"] = serde_json::Value::Null;
        raw["customerMaterialDescription"] = serde_json::json!("White linen");
        let mut garment: CreateOrderInput = serde_json::from_value(raw).unwrap();
        let saved = super::super::types::SavedOrderPricing {
            id: Uuid::nil(),
            material_source: "customer".into(),
            material_id: None,
            material_amount: garment.material_amount,
            is_urgent: garment.is_urgent,
            thobe_type: garment.thobe_type.clone(),
            f_pocket: garment.f_pocket.clone(),
            s_pocket: garment.s_pocket.clone(),
            collar: garment.collar.clone(),
            sleeve: garment.sleeve.clone(),
            patti: garment.patti.clone(),
            emd: garment.emd.clone(),
            base_price: 15.0,
            price: 15.0,
            urgent_charge: 0.0,
            invoice_package_id: None,
        };
        assert!(same_order_pricing(&garment, &saved));
        garment.customer_material_base_price = Some(15.0);
        assert!(same_order_pricing(&garment, &saved));
        garment.customer_material_base_price = Some(18.0);
        assert!(!same_order_pricing(&garment, &saved));
    }

    #[test]
    fn missing_prices_and_unknown_designs_cannot_become_free() {
        let mut garment: CreateOrderInput = serde_json::from_value(order(100.0)).unwrap();
        let id = garment.material_id.unwrap();
        assert!(price_order(&mut garment, &HashMap::new(), &HashMap::new(), None).is_err());
        assert!(price_order(
            &mut garment,
            &HashMap::from([(id, None)]),
            &HashMap::new(),
            None
        )
        .is_err());
        garment.collar = Some("unknown".into());
        assert!(price_order(
            &mut garment,
            &HashMap::from([(id, Some((0.0, 0.0, 0.0)))]),
            &HashMap::new(),
            None
        )
        .is_err());
        garment.collar = None;
        price_order(
            &mut garment,
            &HashMap::from([(id, Some((0.0, 0.0, 0.0)))]),
            &HashMap::new(),
            None,
        )
        .unwrap();
        assert_eq!(garment.price, 0.0);
    }

    #[test]
    fn material_sources_validate_exclusive_details_and_keep_legacy_requests() {
        let legacy: CreateOrderInput = serde_json::from_value(order(100.0)).unwrap();
        assert_eq!(legacy.material_source, MaterialSource::Shop);
        assert!(validate_order(&legacy).is_ok());

        let mut customer_order = order(100.0);
        customer_order["materialSource"] = serde_json::json!("customer");
        customer_order["materialLocationId"] = serde_json::Value::Null;
        customer_order["materialId"] = serde_json::Value::Null;
        customer_order["customerMaterialDescription"] = serde_json::json!("White linen");
        let parse = |value| serde_json::from_value::<CreateOrderInput>(value).unwrap();
        assert!(validate_order(&parse(customer_order.clone())).is_ok());

        for description in [serde_json::Value::Null, serde_json::json!("  ")] {
            let mut invalid = customer_order.clone();
            invalid["customerMaterialDescription"] = description;
            assert!(validate_order(&parse(invalid)).is_err());
        }
        let mut contradictory = customer_order;
        contradictory["materialId"] = order(100.0)["materialId"].clone();
        assert!(validate_order(&parse(contradictory.clone())).is_err());
        contradictory["materialSource"] = serde_json::json!("shop");
        assert!(validate_order(&parse(contradictory)).is_err());
        let mut missing_shop_material = order(100.0);
        missing_shop_material["materialId"] = serde_json::Value::Null;
        assert!(validate_order(&parse(missing_shop_material)).is_err());
    }

    #[test]
    fn unknown_material_can_only_retain_an_existing_orders_saved_price() {
        let mut raw = order(100.0);
        raw["materialSource"] = serde_json::json!("unknown");
        raw["materialId"] = serde_json::Value::Null;
        raw["materialLocationId"] = serde_json::Value::Null;
        let parse = |value| serde_json::from_value::<CreateOrderInput>(value).unwrap();
        assert!(validate_order(&parse(raw.clone())).is_err());
        raw["originalOrderId"] = serde_json::json!(Uuid::new_v4());
        assert!(validate_order(&parse(raw.clone())).is_ok());
        let mut unknown = parse(raw.clone());
        assert!(matches!(
            price_order(&mut unknown, &HashMap::new(), &HashMap::new(), None),
            Err(AppError::BadRequest(message)) if message.contains("choose the actual material")
        ));
        for (field, value) in [
            ("materialId", serde_json::json!(Uuid::new_v4())),
            ("materialLocationId", serde_json::json!(Uuid::new_v4())),
            (
                "customerMaterialDescription",
                serde_json::json!("White linen"),
            ),
        ] {
            let mut contradictory = raw.clone();
            contradictory[field] = value;
            assert!(validate_order(&parse(contradictory)).is_err());
        }
    }

    #[test]
    fn order_quantity_cannot_increase_stock_through_a_negative_decrement() {
        for quantity in [-2.0, 0.0, 0.001, 2.999, f64::INFINITY, f64::NAN] {
            let mut input: CreateOrderInput = serde_json::from_value(order(100.0)).unwrap();
            input.material_amount = quantity;
            assert!(validate_order(&input).is_err());
        }
    }

    fn customer(orders: Vec<serde_json::Value>) -> serde_json::Value {
        serde_json::json!({
            "existingCustomerId": "0197fdd2-6a67-7000-8000-000000000002",
            "measurement": { "date": "2026-07-19", "type": "body", "fit": "medium" },
            "orders": orders,
        })
    }

    fn product(quantity: f64, unit_price: f64) -> serde_json::Value {
        serde_json::json!({
            "productId": "0197fdd2-6a67-7000-8000-000000000003",
            "quantity": quantity,
            "unitPrice": unit_price,
            "branchId": "0197fdd2-6a67-7000-8000-000000000004",
        })
    }

    fn gift_card(amount: f64) -> serde_json::Value {
        serde_json::json!({ "code": "GC-7KMP-4RWT-9DXH", "amount": amount })
    }

    fn invoice(
        discount: f64,
        discount_unit: &str,
        customers: Vec<serde_json::Value>,
    ) -> CreateInvoiceInput {
        input(serde_json::json!({
            "targetDate": "2026-07-26",
            "discount": discount,
            "expectedVatRate": 0.1, "discountUnit": discount_unit,
            "paymentStatus": "unpaid",
            "customers": customers,
        }))
    }

    // A sale with no tailoring at all: the customer blocks are gone and the
    // lines are whatever is passed in.
    fn retail_invoice(extra: serde_json::Value) -> CreateInvoiceInput {
        let mut base = serde_json::json!({
            "targetDate": "2026-07-26",
            "expectedVatRate": 0.1, "discountUnit": "amount",
            "paymentStatus": "unpaid",
        });

        let object = base.as_object_mut().unwrap();
        for (key, value) in extra.as_object().unwrap() {
            object.insert(key.clone(), value.clone());
        }

        input(base)
    }

    fn new_customer(name: &str, mobile_no: &str) -> serde_json::Value {
        let mut block = customer(vec![order(20.0)]);
        block.as_object_mut().unwrap().remove("existingCustomerId");
        block["newCustomer"] = serde_json::json!({"name": name, "mobileNo": mobile_no});
        block
    }

    #[test]
    fn invoice_customers_use_the_standalone_identity_validation() {
        for (name, phone) in [(" ", "33112233"), ("Ahmed", "\t"), ("", "")] {
            let error = validate(&invoice(0.0, "amount", vec![new_customer(name, phone)]));
            assert!(matches!(error, Err(AppError::BadRequest(_))));
        }
        assert!(validate(&invoice(
            0.0,
            "amount",
            vec![new_customer(" Ahmed ", " 33112233 ")]
        ))
        .is_ok());
    }

    #[test]
    fn duplicate_new_customer_blocks_are_rejected_after_trimming() {
        let error = validate(&invoice(
            0.0,
            "amount",
            vec![
                new_customer("Ahmed", "33112233"),
                new_customer(" Ahmed ", " 33112233 "),
            ],
        ))
        .unwrap_err();
        assert!(
            matches!(error, AppError::BadRequest(message) if message.contains("customer 2 repeats customer 1"))
        );
    }

    #[test]
    fn different_family_members_can_share_a_phone_number() {
        assert!(validate(&invoice(
            0.0,
            "amount",
            vec![
                new_customer("Ahmed", "33112233"),
                new_customer("Omar", "33112233"),
            ]
        ))
        .is_ok());
    }

    #[test]
    fn same_name_with_different_phones_is_not_a_duplicate() {
        assert!(validate(&invoice(
            0.0,
            "amount",
            vec![
                new_customer("Ahmed", "33112233"),
                new_customer("Ahmed", "33445566"),
            ]
        ))
        .is_ok());
    }

    #[test]
    fn duplicate_existing_customer_measurements_are_rejected_even_on_different_dates() {
        let first = customer(vec![order(20.0)]);
        let mut second = first.clone();
        second["measurement"]["date"] = serde_json::json!("2026-07-20");
        let error = validate(&invoice(0.0, "amount", vec![first, second])).unwrap_err();
        assert!(
            matches!(error, AppError::BadRequest(message) if message.contains("same measurements"))
        );
    }

    #[test]
    fn one_customer_can_have_distinct_measurement_sets() {
        let first = customer(vec![order(20.0)]);
        let mut second = first.clone();
        second["measurement"]["fit"] = serde_json::json!("loose");
        assert!(validate(&invoice(0.0, "amount", vec![first, second])).is_ok());
    }

    #[test]
    fn different_existing_customers_can_have_identical_measurements() {
        let first = customer(vec![order(20.0)]);
        let mut second = first.clone();
        second["existingCustomerId"] = serde_json::json!("0197fdd2-6a67-7000-8000-000000000008");
        assert!(validate(&invoice(0.0, "amount", vec![first, second])).is_ok());
    }

    #[test]
    fn urgency_adds_a_taxable_charge_after_the_discount() {
        let mut invoice = invoice(10.0, "percent", vec![customer(vec![order(100.0)])]);
        invoice.customers[0].orders[0].is_urgent = true;
        invoice.customers[0].orders[0].urgent_charge = 20.0;
        assert!(validate(&invoice).is_ok());
        assert_eq!(compute_totals(&invoice, 0.1, 0.0).total, 110.0);
        let totals = breakdown(100.0, 50.0, 10.0, DiscountUnit::Percent, 20.0, 0.1, 0.0);
        assert_eq!(totals.taxable, 145.45);
        assert_eq!(totals.vat, 14.55);
        assert_eq!(totals.total, 160.0);
    }

    #[sqlx::test]
    async fn automatic_pricing_keeps_urgent_fees_separate_through_edits(db: sqlx::PgPool) {
        let (_, _, production, _) = crate::test_support::invoice(&db, 0, false).await;
        let material_id: Uuid = sqlx::query_scalar(
            "INSERT INTO materials(name,junior_price,normal_price,large_price) VALUES('Priced cotton',10,20,30) RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO material_stock(material_id,branch_id,quantity) VALUES($1,$2,100)")
            .bind(material_id)
            .bind(production)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO design_options(category,slug,label,cost) VALUES('emd','urgent-compat','Embroidery',2.5),('neck','urgent-compat','Collar',3.5)")
            .execute(&db)
            .await
            .unwrap();
        let mut shop = order(9999.0);
        shop["materialId"] = serde_json::json!(material_id);
        shop["materialAmount"] = serde_json::json!(2.99);
        shop["productionLocationId"] = serde_json::json!(production);
        shop["materialLocationId"] = serde_json::json!(production);
        shop["emd"] = serde_json::json!("urgent-compat");
        shop["isUrgent"] = serde_json::json!(true);
        shop["urgentCharge"] = serde_json::json!(9999.0);
        let mut customer_fabric = order(9999.0);
        customer_fabric["materialSource"] = serde_json::json!("customer");
        customer_fabric["materialLocationId"] = serde_json::Value::Null;
        customer_fabric["materialId"] = serde_json::Value::Null;
        customer_fabric["customerMaterialDescription"] = serde_json::json!("Customer linen");
        customer_fabric["productionLocationId"] = serde_json::json!(production);
        customer_fabric["customerBasePrice"] = serde_json::json!(9999.0);
        customer_fabric["collar"] = serde_json::json!("urgent-compat");
        customer_fabric["isUrgent"] = serde_json::json!(false);
        customer_fabric["urgentCharge"] = serde_json::json!(777.0);
        // Deserialize the HTTP shape directly: submitted prices cannot override the catalog.
        let mut input: CreateInvoiceInput = serde_json::from_value(serde_json::json!({
            "targetDate": "2026-11-01",
            "discount": 10.0,
            "expectedVatRate": 0.1, "discountUnit": "percent",
            "customers": [{
                "newCustomer": {
                    "name": "  Family customer  ",
                    "mobileNo": "  33112233  ",
                    "address": "\n\t Building 1\nRoad 2 \t\n",
                },
                "measurement": { "date": "2026-10-23", "type": "body", "fit": "medium" },
                "orders": [shop, customer_fabric],
            }],
        }))
        .unwrap();
        let state = crate::test_support::state(db.clone(), None, None).await;
        let mut overpaid = input.clone();
        overpaid.payments = vec![serde_json::from_value(serde_json::json!({
            "amount": 40.0, "paymentType": "cash"
        }))
        .unwrap()];
        assert!(matches!(
            create_invoice(&state, overpaid, "staff").await,
            Err(AppError::BadRequest(_))
        ));

        // Only the first order is urgent. Client-submitted charges are ignored.
        // (10 + 2.5 + 15 + 3.5) * 90% + 5 = 32.90.
        let created = create_invoice(&state, input.clone(), "staff")
            .await
            .unwrap();
        assert_eq!(created.total_price, 32.9);
        let editing = get_invoice_for_edit(&state, created.id).await.unwrap();
        let customer = &editing.customers[0];
        assert_eq!(customer.customer_name, "Family customer");
        assert_eq!(customer.customer_mobile_no, "33112233");
        assert_eq!(
            customer.customer_address.as_deref(),
            Some("Building 1\nRoad 2")
        );
        let original_measurement_id = customer.measurement_id.unwrap();
        input.customers[0].existing_customer_id = Some(customer.existing_customer_id);
        input.customers[0].new_customer = None;
        let orders = &editing.customers[0].orders;
        assert_eq!(
            (
                orders[0].base_price,
                orders[0].price,
                orders[0].urgent_charge
            ),
            (10.0, 12.5, 5.0)
        );
        assert_eq!(
            (
                orders[1].base_price,
                orders[1].price,
                orders[1].urgent_charge
            ),
            (15.0, 18.5, 0.0)
        );

        // A higher material tier changes the garment price, keeping both fees intact.
        input.customers[0].orders[0].material_amount = 4.01;
        input.customers[0].measurement.chest = Some(100.0);
        let updated = update_invoice(&state, created.id, input.clone(), "staff", true)
            .await
            .unwrap();
        assert_eq!(updated.total_price, 50.9);
        sqlx::query(
            "UPDATE design_options SET cost=4.5 WHERE category='emd' AND slug='urgent-compat'",
        )
        .execute(&db)
        .await
        .unwrap();
        let updated = update_invoice(&state, created.id, input.clone(), "staff", true)
            .await
            .unwrap();
        assert_eq!(updated.total_price, 52.7);
        let editing = get_invoice_for_edit(&state, created.id).await.unwrap();
        assert_eq!(editing.customers[0].orders[0].price, 34.5);
        assert_eq!(editing.customers[0].orders[0].base_price, 30.0);
        assert_eq!(editing.customers[0].orders[0].urgent_charge, 5.0);
        assert_eq!(editing.customers[0].orders[1].urgent_charge, 0.0);
        assert!(editing.customers[0].orders[0].is_urgent);
        assert!(!editing.customers[0].orders[1].is_urgent);
        assert_ne!(
            editing.customers[0].measurement_id,
            Some(original_measurement_id)
        );
        let history = customers_repository::get_customer(&state, customer.existing_customer_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(history.measurements.len(), 2);
        let original = history
            .measurements
            .iter()
            .find(|measurement| measurement.id == original_measurement_id)
            .unwrap();
        assert_eq!(original.chest, None);
        assert_eq!(editing.customers[0].measurement.chest, Some(100.0));
        let detail = get_invoice(&state, created.id).await.unwrap();
        assert_eq!(detail.totals.subtotal, 53.0);
        assert_eq!(detail.totals.discount_amount, 5.3);
        assert_eq!(detail.totals.urgent_charge, 5.0);
        assert_eq!(detail.totals.total, updated.total_price);
        let stock: f64 = sqlx::query_scalar(
            "SELECT quantity::float8 FROM material_stock WHERE material_id=$1 AND branch_id=$2",
        )
        .bind(material_id)
        .bind(production)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(stock, 95.99);
        let html = super::super::document::render_invoice_document(&state, created.id)
            .await
            .unwrap();
        assert_eq!(html.matches("Urgent charge for this order").count(), 1);
        assert!(html.contains("5.000") && html.contains("52.700"));
        let number = editing.customers[0].customer_number;
        assert!(html.contains(&format!("<dd>C-{number}</dd>")));

        input.customers[0].orders[1].is_urgent = true;
        assert_eq!(
            update_invoice(&state, created.id, input.clone(), "staff", true)
                .await
                .unwrap()
                .total_price,
            57.7
        );
        input.customers[0].orders[0].is_urgent = false;
        let mixed = update_invoice(&state, created.id, input.clone(), "staff", true)
            .await
            .unwrap();
        assert_eq!(mixed.total_price, 52.7);
        let mixed_edit = get_invoice_for_edit(&state, created.id).await.unwrap();
        assert!(!mixed_edit.customers[0].orders[0].is_urgent);
        assert!(mixed_edit.customers[0].orders[1].is_urgent);
        assert_eq!(mixed_edit.customers[0].orders[0].urgent_charge, 0.0);
        assert_eq!(mixed_edit.customers[0].orders[1].urgent_charge, 5.0);

        input.target_date = None;
        for order in &mut input.customers[0].orders {
            order.is_urgent = false;
            order.urgent_charge = 0.0;
        }
        assert_eq!(
            update_invoice(&state, created.id, input, "staff", true)
                .await
                .unwrap()
                .total_price,
            47.7
        );
    }

    #[test]
    fn urgency_sums_each_order_across_customers_without_charging_retail_lines() {
        let mut invoice = invoice(
            10.0,
            "percent",
            vec![customer(vec![order(100.0)]), customer(vec![order(100.0)])],
        );
        invoice.customers[1].existing_customer_id = Some(Uuid::from_u128(8));
        invoice.customers[0].orders[0].is_urgent = true;
        invoice.customers[0].orders[0].urgent_charge = 10.01;
        invoice.customers[1].orders[0].is_urgent = true;
        invoice.customers[1].orders[0].urgent_charge = 20.02;
        invoice.products = vec![serde_json::from_value(product(1.0, 50.0)).unwrap()];
        invoice.gift_cards = vec![serde_json::from_value(gift_card(25.0)).unwrap()];
        assert!(validate(&invoice).is_ok());
        let totals = compute_totals(&invoice, 0.1, 0.0);
        assert_eq!(totals.urgent_charge, 30.03);
        assert_eq!(totals.total, 280.03);
        invoice.customers[1].orders[0].urgent_charge = 0.0;
        assert!(validate(&invoice).is_err());
    }

    #[test]
    fn urgency_requires_a_positive_charge_and_regular_invoices_have_none() {
        let mut invoice = invoice(0.0, "amount", vec![customer(vec![order(100.0)])]);
        assert!(!invoice.customers[0].orders[0].is_urgent);
        assert_eq!(invoice.collection_method.as_str(), "pickup");
        invoice.customers[0].orders[0].is_urgent = true;
        for charge in [0.0, -1.0, 0.004, f64::NAN, f64::INFINITY] {
            invoice.customers[0].orders[0].urgent_charge = charge;
            assert!(validate(&invoice).is_err(), "{charge}");
        }
        invoice.customers[0].orders[0].urgent_charge = 0.01;
        assert!(validate(&invoice).is_ok());
        invoice.customers[0].orders[0].is_urgent = false;
        assert!(validate(&invoice).is_err());
    }

    #[test]
    fn urgency_requires_a_target_date_but_regular_invoices_can_omit_it() {
        let mut invoice = invoice(0.0, "amount", vec![customer(vec![order(100.0)])]);
        let target_date = invoice.target_date;
        invoice.target_date = None;
        assert!(validate(&invoice).is_ok());

        invoice.customers[0].orders[0].is_urgent = true;
        invoice.customers[0].orders[0].urgent_charge = 10.0;
        let error = validate(&invoice).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(message) if message.contains("target date")));

        invoice.target_date = target_date;
        assert!(validate(&invoice).is_ok());
    }

    #[test]
    fn delivery_charge_is_server_resolved_once_and_preserved_on_edits() {
        let mut invoice = input(
            serde_json::json!({"expectedVatRate": 0.1, "discountUnit":"percent", "discount":10, "collectionMethod":"delivery", "expectedDeliveryCharge":3, "products":[{"productId":Uuid::new_v4(), "branchId":Uuid::new_v4(), "quantity":2, "unitPrice":50}]}),
        );
        resolve_delivery_charge(&mut invoice, Some(3.0), None).unwrap();
        let totals = compute_totals(&invoice, 0.1, 0.0);
        assert_eq!(totals.total, 93.0);
        assert_eq!(totals.taxable, 84.55);
        assert_eq!(totals.vat, 8.45);
        let saved = repository::LockedInvoice {
            kind: "sale".into(),
            delivery_charge: 3.0,
            collection_method: "delivery".into(),
            vat_rate: 0.1,
            total_price: 93.0,
            invoice_date: chrono::Utc::now(),
        };
        resolve_delivery_charge(&mut invoice, Some(7.0), Some(&saved)).unwrap();
        assert_eq!(invoice.delivery_charge, 3.0);
        resolve_delivery_charge(&mut invoice, None, Some(&saved)).unwrap();
        assert!(resolve_delivery_charge(&mut invoice, None, None).is_err());
        assert!(matches!(
            resolve_delivery_charge(&mut invoice, Some(7.0), None),
            Err(AppError::Conflict(_))
        ));
        invoice.collection_method = super::super::types::CollectionMethod::Pickup;
        resolve_delivery_charge(&mut invoice, None, Some(&saved)).unwrap();
        assert_eq!(invoice.delivery_charge, 0.0);
        assert_eq!(compute_totals(&invoice, 0.1, 0.0).total, 90.0);
    }

    #[test]
    fn collection_method_accepts_only_delivery_or_pickup() {
        use super::super::types::CollectionMethod;
        for method in ["delivery", "pickup"] {
            let parsed: CollectionMethod =
                serde_json::from_value(serde_json::json!(method)).unwrap();
            assert_eq!(parsed.as_str(), method);
        }
        assert!(serde_json::from_value::<CollectionMethod>(serde_json::json!("courier")).is_err());
    }

    #[test]
    fn line_prices_are_gross_so_no_vat_is_added_on_top() {
        let input = invoice(
            0.0,
            "amount",
            vec![customer(vec![order(100.0), order(100.0)])],
        );
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 200.0);
    }

    #[test]
    fn flat_discount_comes_off_the_gross() {
        let input = invoice(50.0, "amount", vec![customer(vec![order(150.0)])]);
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 100.0);
    }

    #[test]
    fn percentage_discount_applies_to_the_gross() {
        let input = invoice(10.0, "percent", vec![customer(vec![order(200.0)])]);
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 180.0);
    }

    #[test]
    fn discount_larger_than_subtotal_floors_at_zero() {
        let input = invoice(500.0, "amount", vec![customer(vec![order(100.0)])]);
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 0.0);
    }

    #[test]
    fn a_product_line_is_priced_per_unit_and_gross_like_an_order() {
        let input = retail_invoice(serde_json::json!({ "products": [product(3.0, 40.0)] }));
        // 3 × 40 = 120 gross, VAT extracted rather than added
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 120.0);
    }

    #[test]
    fn products_and_orders_share_one_gross_subtotal() {
        let mut input = invoice(0.0, "amount", vec![customer(vec![order(100.0)])]);
        input.products = serde_json::from_value(serde_json::json!([product(1.0, 100.0)])).unwrap();
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 200.0);
    }

    #[test]
    fn a_single_purpose_card_sale_includes_vat_at_issue() {
        let input = retail_invoice(serde_json::json!({ "giftCards": [gift_card(200.0)] }));
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 200.0);
    }

    #[test]
    fn vat_is_extracted_from_the_goods_sold_alongside_a_gift_card() {
        let input = retail_invoice(serde_json::json!({
            "products": [product(1.0, 100.0)],
            "giftCards": [gift_card(200.0)],
        }));
        // Both goods and voucher funding include VAT.
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 300.0);
    }

    #[test]
    fn a_percentage_discount_does_not_reach_gift_card_sales() {
        let mut input = retail_invoice(serde_json::json!({
            "products": [product(1.0, 100.0)],
            "giftCards": [gift_card(200.0)],
        }));
        input.discount = 10.0;
        input.discount_unit = DiscountUnit::Percent;
        // 10% off the 100 of gross goods only: 90, plus 200
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 290.0);
    }

    #[test]
    fn an_invoice_with_nothing_to_redeem_reports_a_positive_zero() {
        let input = retail_invoice(serde_json::json!({ "products": [product(1.0, 100.0)] }));
        // -0.0 == 0.0, so this checks the sign bit rather than the value: a
        // negative zero would reach the client as "-0.0".
        assert!(compute_totals(&input, 0.1, 0.0).redeemed.is_sign_positive());
    }

    #[test]
    fn redeeming_a_gift_card_does_not_change_the_invoice_total() {
        let input = retail_invoice(serde_json::json!({
            "products": [product(1.0, 100.0)],
            "giftCardRedemptions": [{ "code": "GC-7KMP-4RWT-9DXH", "amount": 50.0 }],
        }));
        let totals = compute_totals(&input, 0.1, 0.0);
        assert_eq!(totals.total, 100.0);
        assert_eq!(totals.redeemed, 50.0);
    }

    // The breakdown is what the printed document shows, so what matters is
    // that its parts add up to the total printed beside them: the net and
    // the extracted VAT always sum back to the discounted gross.
    #[test]
    fn the_breakdown_splits_the_discounted_gross_into_net_and_vat() {
        let totals = breakdown(133.33, 0.0, 7.5, DiscountUnit::Percent, 0.0, 0.1, 0.0);
        assert_eq!(totals.subtotal, 133.33);
        assert_eq!(totals.discount_amount, 10.0);
        // 123.33 gross deflates to a 112.12 net with 11.21 of VAT inside it.
        assert_eq!(totals.taxable, 112.12);
        assert_eq!(totals.vat, 11.21);
        // Summed in floats, so rounded before comparing: 112.12 + 11.21 is
        // 123.33000000000001 in f64, not 123.33.
        assert_eq!(round2(totals.taxable + totals.vat), totals.total);
    }

    #[test]
    fn the_breakdown_reports_the_discount_it_actually_applied() {
        // Asking for 500 off a 100 sale discounts 100, not 500 — otherwise the
        // document would print a discount line that overshoots the subtotal.
        let totals = breakdown(100.0, 0.0, 500.0, DiscountUnit::Amount, 0.0, 0.1, 0.0);
        assert_eq!(totals.discount_amount, 100.0);
        assert_eq!(totals.taxable, 0.0);
        assert_eq!(totals.vat, 0.0);
        assert_eq!(totals.total, 0.0);
    }

    #[test]
    fn gift_card_sales_are_taxed_inside_the_face_value() {
        let totals = breakdown(100.0, 200.0, 0.0, DiscountUnit::Amount, 0.0, 0.1, 0.0);
        // Both merchandise and voucher funding include VAT.
        assert_eq!(totals.taxable, 272.73);
        assert_eq!(totals.vat, 27.27);
        assert_eq!(totals.gift_card_sales, 200.0);
        assert_eq!(totals.total, 300.0);
    }

    #[test]
    fn payment_summary_follows_the_balance() {
        let unpaid = payment_summary(200.0, 0.0, 0.0);
        assert_eq!(unpaid.payment_status, "unpaid");
        assert_eq!(unpaid.balance_due, 200.0);

        let partial = payment_summary(200.0, 0.0, 80.0);
        assert_eq!(partial.payment_status, "partial");
        assert_eq!(partial.amount_paid, 80.0);
        assert_eq!(partial.balance_due, 120.0);

        let paid = payment_summary(200.0, 0.0, 200.0);
        assert_eq!(paid.payment_status, "paid");
        assert_eq!(paid.balance_due, 0.0);
    }

    #[test]
    fn gift_card_tender_counts_towards_settlement() {
        let summary = payment_summary(300.0, 200.0, 100.0);
        assert_eq!(summary.payment_status, "paid");
        assert_eq!(summary.balance_due, 0.0);
    }

    #[test]
    fn validate_payment_amount_rejects_non_positive_and_overpay() {
        assert!(validate_payment_amount(0.0, 200.0, 0.0, 0.0).is_err());
        assert!(validate_payment_amount(0.004, 200.0, 0.0, 0.0).is_err());
        assert!(validate_payment_amount(0.005, 200.0, 0.0, 0.0).is_ok());
        assert!(validate_payment_amount(-5.0, 200.0, 0.0, 0.0).is_err());
        assert!(validate_payment_amount(121.0, 200.0, 0.0, 80.0).is_err());
        assert!(validate_payment_amount(120.0, 200.0, 0.0, 80.0).is_ok());
    }

    #[test]
    fn validate_kept_payments_rejects_an_edit_shrunk_below_what_was_taken() {
        // 500 already taken against a total rebuilt down to 400.
        let error = validate_kept_payments(500.0, 400.0, 0.0).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
        // Tender counts too: 100 paid plus 200 in gift cards covers a 300
        // total exactly, but not a fils less.
        assert!(validate_kept_payments(100.0, 300.0, 200.0).is_ok());
        assert!(validate_kept_payments(100.0, 299.99, 200.0).is_err());
    }

    #[test]
    fn rejects_customer_with_both_existing_id_and_new_customer() {
        let mut invoice = invoice(0.0, "amount", vec![customer(vec![order(100.0)])]);
        invoice.customers[0].new_customer = Some(super::super::types::NewCustomerInput {
            name: "Ahmed".to_string(),
            mobile_no: "0500000000".to_string(),
            address: None,
        });
        assert!(validate(&invoice).is_err());
    }

    #[test]
    fn rejects_customer_with_no_orders() {
        let invoice = invoice(0.0, "amount", vec![customer(vec![])]);
        assert!(validate(&invoice).is_err());
    }

    #[test]
    fn rejects_a_measurement_without_a_canonical_type_or_nonblank_fit() {
        for measurement in [
            serde_json::json!({ "date": "2026-07-19", "fit": "medium" }),
            serde_json::json!({ "date": "2026-07-19", "type": "sample" }),
            serde_json::json!({ "date": "2026-07-19", "type": "shirt", "fit": "medium" }),
            serde_json::json!({ "date": "2026-07-19", "type": "body", "fit": "" }),
            serde_json::json!({ "date": "2026-07-19", "type": " body ", "fit": "medium" }),
            serde_json::json!({ "date": "2026-07-19", "type": "body", "fit": " \t\n " }),
        ] {
            let invoice = invoice(
                0.0,
                "amount",
                vec![serde_json::json!({
                    "existingCustomerId": "0197fdd2-6a67-7000-8000-000000000002",
                    "measurement": measurement,
                    "orders": [order(100.0)],
                })],
            );
            let error = validate(&invoice).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{measurement}");
        }
    }

    #[test]
    fn rejects_invoice_with_no_customers() {
        let invoice = invoice(0.0, "amount", vec![]);
        assert!(validate(&invoice).is_err());
    }

    fn material(quantity: f64, line_total: f64) -> serde_json::Value {
        serde_json::json!({
            "materialId": "0197fdd2-6a67-7000-8000-000000000001",
            "branchId": "0197fdd2-6a67-7000-8000-000000000005",
            "quantity": quantity, "lineTotal": line_total,
        })
    }

    #[test]
    fn material_only_sale_needs_no_customer_or_measurements() {
        let invoice = retail_invoice(serde_json::json!({ "materials": [material(2.5, 27.5)] }));
        assert!(validate(&invoice).is_ok());
        assert!(invoice.customers.is_empty());
        assert_eq!(compute_totals(&invoice, 0.1, 0.0).total, 27.5);
        assert!(
            retail_invoice(serde_json::json!({ "products": [product(1.0, 10.0)] }))
                .materials
                .is_empty()
        );
    }

    #[test]
    fn material_sales_share_discount_and_payment_rules_with_other_goods() {
        let mut invoice = retail_invoice(serde_json::json!({
            "materials": [material(2.5, 27.5)], "products": [product(1.0, 22.0)],
            "discount": 10.0, "expectedVatRate": 0.1, "discountUnit": "percent", "giftCards": [gift_card(10.0)],
            "payments": [{ "amount": 54.55, "paymentType": "cash" }],
        }));
        assert_eq!(compute_totals(&invoice, 0.1, 0.0).total, 54.55);
        assert!(validate(&invoice).is_ok());
        invoice.payments[0].amount = 54.56;
        assert!(validate(&invoice).is_err());
    }

    #[test]
    fn material_sales_and_urgent_orders_share_discounts_but_not_urgent_charges() {
        let mut input = invoice(10.0, "percent", vec![customer(vec![order(100.0)])]);
        input.materials = serde_json::from_value(serde_json::json!([material(2.5, 27.5)])).unwrap();
        input.customers[0].orders[0].is_urgent = true;
        input.customers[0].orders[0].urgent_charge = 5.0;
        assert!(validate(&input).is_ok());
        assert_eq!(compute_totals(&input, 0.1, 0.0).total, 119.75);
        assert_eq!(compute_totals(&input, 0.1, 0.0).urgent_charge, 5.0);
    }

    #[test]
    fn material_sales_reject_invalid_numbers() {
        let mut invoice = retail_invoice(serde_json::json!({ "materials": [material(2.5, 27.5)] }));
        for quantity in [0.0, -1.0, 0.001, 1.234, f64::INFINITY, f64::NAN] {
            invoice.materials[0].quantity = quantity;
            assert!(validate(&invoice).is_err());
        }
        invoice.materials[0].quantity = 2.5;
        for price in [-1.0, 1.234, f64::INFINITY, f64::NAN] {
            invoice.materials[0].line_total = price;
            assert!(validate(&invoice).is_err());
        }
        invoice.materials[0].line_total = 0.0;
        assert!(validate(&invoice).is_ok());
    }

    #[test]
    fn accepts_an_invoice_of_only_products() {
        let invoice = retail_invoice(serde_json::json!({ "products": [product(2.0, 30.0)] }));
        assert!(validate(&invoice).is_ok());
    }

    #[test]
    fn accepts_an_invoice_of_only_gift_cards() {
        let invoice = retail_invoice(serde_json::json!({ "giftCards": [gift_card(150.0)] }));
        assert!(validate(&invoice).is_ok());
    }

    #[test]
    fn rejects_an_invoice_with_no_lines_of_any_kind() {
        let invoice = retail_invoice(serde_json::json!({}));
        let error = validate(&invoice).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
    }

    #[test]
    fn rejects_a_product_line_without_a_quantity() {
        for quantity in [0.0, -1.0] {
            let invoice =
                retail_invoice(serde_json::json!({ "products": [product(quantity, 30.0)] }));
            let error = validate(&invoice).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{quantity}");
        }
    }

    #[test]
    fn rejects_the_same_gift_card_applied_twice_to_one_invoice() {
        let invoice = retail_invoice(serde_json::json!({
            "products": [product(1.0, 500.0)],
            "giftCardRedemptions": [
                { "code": "GC-7KMP-4RWT-9DXH", "amount": 50.0 },
                { "code": " 7kmp4rwt9dxh ", "amount": 25.0 },
            ],
        }));
        let error = validate(&invoice).unwrap_err();
        assert!(
            matches!(error, AppError::BadRequest(message) if message.contains("same gift card"))
        );
    }

    #[test]
    fn rejects_redemptions_worth_more_than_the_invoice() {
        let invoice = retail_invoice(serde_json::json!({
            "products": [product(1.0, 100.0)],
            "giftCardRedemptions": [{ "code": "GC-7KMP-4RWT-9DXH", "amount": 200.0 }],
        }));
        let error = validate(&invoice).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
    }

    #[test]
    fn accepts_a_redemption_that_settles_the_invoice_exactly() {
        let invoice = retail_invoice(serde_json::json!({
            "products": [product(1.0, 100.0)],
            "giftCardRedemptions": [{ "code": "GC-7KMP-4RWT-9DXH", "amount": 100.0 }],
        }));
        assert!(validate(&invoice).is_ok());
    }

    #[test]
    fn rejects_upfront_payments_covering_more_than_the_total() {
        let mut input = invoice(0.0, "amount", vec![customer(vec![order(100.0)])]);
        input.payments =
            serde_json::from_value(serde_json::json!([{ "amount": 150.0, "paymentType": "cash" }]))
                .unwrap();
        let error = validate(&input).unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
    }

    #[test]
    fn upfront_payments_must_remain_positive_after_rounding() {
        for amount in [-1.0, 0.0, 0.004, 0.005, 0.01] {
            let mut input = invoice(0.0, "amount", vec![customer(vec![order(100.0)])]);
            input.payments = serde_json::from_value(serde_json::json!([
                { "amount": 10.0, "paymentType": "cash" },
                { "amount": amount, "paymentType": "card" },
            ]))
            .unwrap();
            if amount < 0.005 {
                let error = validate(&input).unwrap_err();
                assert!(matches!(error, AppError::BadRequest(message)
                    if message == "a payment has to be greater than zero"));
            } else {
                assert!(validate(&input).is_ok());
            }
        }
    }

    #[test]
    fn accepts_upfront_payments_within_the_total() {
        let mut input = invoice(0.0, "amount", vec![customer(vec![order(100.0)])]);
        input.payments = serde_json::from_value(serde_json::json!([
            { "amount": 40.0, "paymentType": "cash" },
            { "amount": 60.0, "paymentType": "card" },
        ]))
        .unwrap();
        assert!(validate(&input).is_ok());
    }
    fn snapshot(chest: f64) -> CreateMeasurementInput {
        serde_json::from_value(serde_json::json!({
            "date": "2026-10-17", "type": "body", "fit": "medium", "chest": chest,
        }))
        .unwrap()
    }

    #[test]
    fn unchanged_edits_keep_the_original_snapshot_after_a_later_visit() {
        let old = Uuid::from_u128(1);
        let later = Uuid::from_u128(2);
        let candidates = vec![(later, snapshot(110.0)), (old, snapshot(100.0))];
        assert_eq!(
            reusable_measurement(&candidates, &[old], &snapshot(100.0)),
            Some(old)
        );
    }

    #[test]
    fn changed_measurements_do_not_reuse_a_different_snapshot() {
        let old = Uuid::from_u128(1);
        assert_eq!(
            reusable_measurement(&[(old, snapshot(100.0))], &[old], &snapshot(120.0)),
            None
        );
    }

    #[test]
    fn unchanged_latest_measurements_can_be_reused_for_a_new_invoice() {
        let id = Uuid::from_u128(1);
        assert_eq!(
            reusable_measurement(&[(id, snapshot(100.0))], &[], &snapshot(100.0)),
            Some(id)
        );
    }

    #[test]
    fn an_old_match_is_not_reused_for_a_new_invoice_after_measurements_change() {
        let candidates = vec![
            (Uuid::from_u128(2), snapshot(110.0)),
            (Uuid::from_u128(1), snapshot(100.0)),
        ];
        assert_eq!(
            reusable_measurement(&candidates, &[], &snapshot(100.0)),
            None
        );
    }

    #[test]
    fn invoice_snapshots_are_reused_without_rewriting_their_original_date() {
        let id = Uuid::from_u128(1);
        let recorded = snapshot(100.0);
        let mut edited = recorded.clone();
        edited.date = chrono::NaiveDate::from_ymd_opt(2026, 10, 18).unwrap();
        let candidates = vec![(id, recorded.clone())];
        assert_eq!(reusable_measurement(&candidates, &[id], &edited), Some(id));
        assert_eq!(candidates[0].1, recorded);
    }
}

/// A measurement snapshot for a new customer block: reuse the latest row when
/// nothing changed, insert a fresh one otherwise.
///
/// An unknown existing_customer_id surfaces as a foreign-key violation on the
/// insert, which the AppError conversion maps to a 400.
fn reusable_measurement(
    candidates: &[(Uuid, CreateMeasurementInput)],
    invoice_measurement_ids: &[Uuid],
    measurement: &CreateMeasurementInput,
) -> Option<Uuid> {
    // Prefer the invoice's own unchanged snapshot, even if a later visit has
    // recorded different measurements. Otherwise retain the create rule:
    // reuse the latest record only when its values match.
    candidates
        .iter()
        .find(|(id, values)| {
            invoice_measurement_ids.contains(id) && measurement_values_equal(values, measurement)
        })
        .or_else(|| {
            candidates
                .first()
                .filter(|(_, values)| measurement_values_equal(values, measurement))
        })
        .map(|(id, _)| *id)
}

async fn resolve_measurement(
    tx: &mut sqlx::PgTransaction<'_>,
    customer_id: Uuid,
    measurement: &CreateMeasurementInput,
    invoice_measurement_ids: &[Uuid],
) -> Result<Uuid, AppError> {
    let candidates =
        customers_repository::measurement_candidates(tx, customer_id, invoice_measurement_ids)
            .await?;
    match reusable_measurement(&candidates, invoice_measurement_ids, measurement) {
        Some(id) => Ok(id),
        None => Ok(customers_repository::insert_measurement(tx, customer_id, measurement).await?),
    }
}

/// Takes the per-item lock of every material and product this invoice is
/// about to take or hand back stock for, before any stock row is touched.
/// Transfers and receipts hold that lock while they write several locations
/// of one item; an invoice can now sell one item from two locations too, so
/// without it a sale and a transfer between the same two locations could each
/// hold one stock row and wait for the other's. Locking every item first, in
/// one fixed order (materials, then products, each by id), also keeps two
/// sales from locking items in opposite orders.
async fn lock_stock_items(
    tx: &mut sqlx::PgTransaction<'_>,
    mut material_ids: Vec<Uuid>,
    mut product_ids: Vec<Uuid>,
) -> Result<(), AppError> {
    material_ids.sort();
    material_ids.dedup();
    product_ids.sort();
    product_ids.dedup();
    for material_id in material_ids {
        materials_repository::lock_material(tx, material_id).await?;
    }
    for product_id in product_ids {
        products_repository::lock_product(tx, product_id).await?;
    }
    Ok(())
}

/// The materials and products the new lines of `input` take stock from.
fn input_stock_items(input: &CreateInvoiceInput) -> (Vec<Uuid>, Vec<Uuid>) {
    let mut materials: Vec<Uuid> = input
        .customers
        .iter()
        .flat_map(|customer| &customer.orders)
        .filter_map(|order| order.material_id)
        .collect();
    materials.extend(input.materials.iter().map(|line| line.material_id));
    let products = input.products.iter().map(|line| line.product_id).collect();
    (materials, products)
}

/// Writes the rebuilt garment lines, returning each new order id paired with
/// the original id the client sent (when the line was kept). The pairing lets
/// an edit carry production records and audit identity onto the rebuilt rows.
async fn write_customer_orders(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    measurement_id: Uuid,
    orders: &[CreateOrderInput],
    package_ids: &[Uuid],
    stock: &StockContext,
) -> Result<Vec<(Uuid, Option<Uuid>)>, AppError> {
    let mut written = Vec::with_capacity(orders.len());
    for order in orders {
        if !repository::is_production_location(tx, order.production_location_id).await? {
            return Err(AppError::BadRequest(
                "pick an active location that produces orders".into(),
            ));
        }
        // Customer fabric is allocated to this garment, never entered into shop stock.
        let consumed = match order.material_id {
            Some(material_id) => {
                let stock_location = order.material_location_id.ok_or_else(|| {
                    AppError::BadRequest("pick where this material comes from".into())
                })?;
                if !repository::is_stock_location(tx, stock_location).await? {
                    return Err(AppError::BadRequest(
                        "pick an active location that holds stock".into(),
                    ));
                }
                if materials_repository::material_name(tx, material_id)
                    .await?
                    .is_none()
                {
                    return Err(AppError::BadRequest(format!(
                        "no material with id {material_id}"
                    )));
                }
                Some((material_id, stock_location))
            }
            None => None,
        };

        // The order goes in first so its stock movement can point at it; a
        // refused decrement below still rolls the whole invoice back.
        let new_id = repository::insert_order(
            tx,
            invoice_id,
            measurement_id,
            order,
            round2(order.urgent_charge),
            order.package_index.map(|index| package_ids[index]),
        )
        .await?;

        if let Some((material_id, stock_location)) = consumed {
            let decremented = materials_repository::decrement_stock(
                tx,
                material_id,
                stock_location,
                order.material_amount,
                &stock.clone().order(new_id),
            )
            .await?;
            if !decremented {
                let name = materials_repository::material_name(tx, material_id)
                    .await?
                    .unwrap_or_else(|| "material".into());
                return Err(AppError::BadRequest(format!(
                    "not enough {name} in stock at the selected location"
                )));
            }
        }
        written.push((new_id, order.original_order_id));
    }

    Ok(written)
}

async fn write_material_lines(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    materials: &[CreateMaterialLineInput],
    stock: &StockContext,
) -> Result<Vec<(Uuid, Option<Uuid>)>, AppError> {
    let mut written = Vec::with_capacity(materials.len());
    for line in materials {
        if !repository::is_stock_location(tx, line.branch_id).await? {
            return Err(AppError::BadRequest(
                "pick an active stock-holding location for material sales".into(),
            ));
        }
        // The line goes in first so its stock movement can point at it. An
        // unknown material inserts no line, and so has no stock either.
        let new_id =
            match repository::insert_material_item(tx, invoice_id, line, material_unit_price(line))
                .await
            {
                Err(sqlx::Error::RowNotFound) => {
                    return Err(AppError::BadRequest(
                        "not enough material in stock at the selected location".into(),
                    ))
                }
                other => other?,
            };
        // The same guarded decrement used by tailoring orders runs in the
        // invoice transaction, so repeated and mixed lines share availability.
        if !materials_repository::decrement_stock(
            tx,
            line.material_id,
            line.branch_id,
            line.quantity,
            &stock.clone().invoice_item(new_id),
        )
        .await?
        {
            return Err(AppError::BadRequest(
                "not enough material in stock at the selected location".into(),
            ));
        }
        written.push((new_id, line.original_item_id));
    }
    Ok(written)
}

async fn write_product_lines(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    products: &[CreateProductLineInput],
    package_ids: &[Uuid],
    stock: &StockContext,
) -> Result<Vec<(Uuid, Option<Uuid>)>, AppError> {
    let mut written = Vec::with_capacity(products.len());
    for line in products {
        // The line is written before the stock comes off so the movement can
        // point at it; a refused decrement still rolls the invoice back.
        let description = products_repository::product_name(tx, line.product_id)
            .await?
            .ok_or_else(|| {
                AppError::BadRequest(format!("no product with id {}", line.product_id))
            })?;

        let new_id = repository::insert_product_item(
            tx,
            invoice_id,
            line,
            &description,
            product_line_total(line),
            line.package_index.map(|index| package_ids[index]),
        )
        .await?;

        // The decrement is guarded in SQL, so `None` means the location either
        // never stocked this product or no longer holds enough of it.
        let decremented = products_repository::decrement_stock(
            tx,
            line.product_id,
            line.branch_id,
            line.quantity,
            &stock.clone().invoice_item(new_id),
        )
        .await?;

        if decremented.is_none() {
            return Err(AppError::BadRequest(format!(
                "not enough {description} in stock at the selected location"
            )));
        }
        written.push((new_id, line.original_item_id));
    }

    Ok(written)
}

/// Issue paid cards and their sale lines atomically, retaining allowed codes on invoice edits.
async fn write_gift_card_sales(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    customer_id: Option<Uuid>,
    gift_cards: &[CreateGiftCardLineInput],
    region: &str,
) -> Result<Vec<IssuedGiftCard>, AppError> {
    let mut issued = Vec::with_capacity(gift_cards.len());
    for card in gift_cards {
        let (gift_card_id, code) = if card.code.trim().is_empty() {
            let input = crate::features::gift_cards::types::CreateGiftCardInput {
                amount: card.amount,
                customer_id,
                expires_on: card.expires_on,
                bought_for: card.bought_for.clone(),
                recipient_phone: card.recipient_phone.clone(),
            };
            gift_cards_service::issue_gift_card(tx, &input, region, None).await?
        } else {
            // Existing invoice lines retain their issued code when rebuilt.
            let code = gift_cards_service::normalize_code(&card.code)?;
            let phone = gift_cards_service::recipient_phone(&card.recipient_phone, region)?;
            let id = gift_cards_repository::insert_gift_card(
                tx,
                &code,
                card.amount,
                customer_id,
                card.expires_on,
                card.bought_for.as_deref(),
                Some(&phone),
            )
            .await?;
            crate::features::notifications::repository::request_gift_card(tx, id).await?;
            (id, code)
        };

        repository::insert_gift_card_item(
            tx,
            invoice_id,
            gift_card_id,
            &format!("Single-purpose gift card {code}"),
            card.amount,
        )
        .await?;
        issued.push(IssuedGiftCard {
            id: gift_card_id,
            code,
        });
    }

    Ok(issued)
}

/// Spend valid cards and record tender atomically, returning only sale-backed prepaid value.
/// Standalone credit settles the purchase while leaving VAT on the supplied goods/services.
async fn write_redemptions(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    date: NaiveDate,
    redemptions: &[GiftCardRedemptionInput],
    previous_card_ids: &[Uuid],
) -> Result<f64, AppError> {
    let mut prepaid_amount = 0.0;
    for redemption in redemptions {
        let code = gift_cards_service::normalize_code(&redemption.code)?;
        let gift_card_id = if previous_card_ids.is_empty() {
            gift_cards_service::redeem(tx, &code, redemption.amount, date).await?
        } else {
            gift_cards_service::redeem_for_invoice_edit(
                tx,
                &code,
                redemption.amount,
                date,
                previous_card_ids,
            )
            .await?
        };
        // Only an actual sale invoice establishes previously accounted VAT.
        // Standalone credit settles the balance without reducing the tax base.
        if repository::voucher_has_sale_invoice(tx, gift_card_id).await? {
            prepaid_amount += redemption.amount;
        }

        gift_cards_repository::insert_redemption(tx, gift_card_id, invoice_id, redemption.amount)
            .await?;
    }

    Ok(round2(prepaid_amount))
}

/// Create lines, stock movements, payments, and card tender in one transaction.
/// Finalize saved tax figures from actual card provenance before committing the invoice.
pub async fn create_invoice(
    state: &AppState,
    mut input: CreateInvoiceInput,
    actor: impl Into<Actor>,
) -> Result<CreatedInvoice, AppError> {
    let stock_actor: Actor = actor.into();
    let actor = stock_actor.id().unwrap_or_default();
    let vat_rate = state.vat_rate()?;
    validate_expected_vat(input.expected_vat_rate, vat_rate)?;
    validate_original_ids(&input, &HashMap::new(), &HashMap::new())?;
    for card in &mut input.gift_cards {
        card.code.clear();
    }
    let mut tx = state.db().begin().await?;
    lock_customer_numbers_if_needed(&mut tx, &input).await?;
    resolve_new_buyer(&mut tx, &mut input).await?;
    normalize_fulfilment(&mut input);
    validate_invoice_locations(&mut tx, &input, None).await?;
    // An advance is taken where the invoice is issued.
    let issuing_branch = input.issuing_branch_id.or(input.branch_id);
    if let Some(branch) = issuing_branch {
        crate::features::branch_closing::ensure_open(state, &mut tx, branch).await?;
    }
    resolve_order_prices(
        &mut tx,
        &mut input,
        state.urgent_charge_rule()?,
        state.customer_material_base_price()?,
        &HashMap::new(),
    )
    .await?;
    let sold_packages =
        packages::resolve_packages(&mut tx, &mut input, &[], &HashMap::new()).await?;
    resolve_delivery_charge(&mut input, state.delivery_charge()?, None)?;
    validate(&input)?;

    let totals = compute_totals(&input, vat_rate, 0.0);

    // invoice_date is server-set (DEFAULT now()) — the only date staff enter
    // is the promised target_date. Its actual value comes back here so gift
    // card expiry is checked against the creation date.
    let (invoice_id, invoice_date) = repository::insert_invoice(
        &mut tx,
        &input,
        totals.total,
        totals.redeemed,
        totals.urgent_charge,
        actor,
        vat_rate,
        totals.taxable,
        totals.vat,
    )
    .await?;

    for payment in &input.payments {
        repository::insert_payment(
            &mut tx,
            invoice_id,
            None,
            payment.amount,
            Some(payment.payment_type.as_str()),
            issuing_branch,
            actor,
        )
        .await?;
    }

    let package_ids = packages::insert_packages(&mut tx, invoice_id, &sold_packages).await?;
    let (material_ids, product_ids) = input_stock_items(&input);
    lock_stock_items(&mut tx, material_ids, product_ids).await?;
    let stock = StockContext::new(Reason::Sale, &stock_actor).invoice(invoice_id);
    for customer in &input.customers {
        let customer_id = resolve_customer_id(&mut tx, customer).await?;
        let measurement_id =
            resolve_measurement(&mut tx, customer_id, &customer.measurement, &[]).await?;
        let _ = write_customer_orders(
            &mut tx,
            invoice_id,
            measurement_id,
            &customer.orders,
            &package_ids,
            &stock,
        )
        .await?;
    }

    let _ = write_product_lines(&mut tx, invoice_id, &input.products, &package_ids, &stock).await?;
    let _ = write_material_lines(&mut tx, invoice_id, &input.materials, &stock).await?;

    let gift_cards = write_gift_card_sales(
        &mut tx,
        invoice_id,
        input.customer_id,
        &input.gift_cards,
        &state.notifications().default_region,
    )
    .await?;

    let prepaid_amount = write_redemptions(
        &mut tx,
        invoice_id,
        // Expiry is a calendar date; the sale's moment carries a time.
        invoice_date.date_naive(),
        &input.gift_card_redemptions,
        &[],
    )
    .await?;

    let totals = compute_totals(&input, vat_rate, prepaid_amount);
    repository::update_tax_snapshot(&mut tx, invoice_id, totals.taxable, totals.vat).await?;

    repository::insert_edit_event(
        &mut tx,
        invoice_id,
        "created",
        Some(actor),
        &[],
        None,
        Some(totals.total),
    )
    .await?;

    crate::features::notifications::repository::request_notification(
        &mut tx, invoice_id, "invoice", None,
    )
    .await?;

    tx.commit().await?;

    tracing::info!(
        invoice_id = %invoice_id,
        total = totals.total,
        gift_card_redeemed = totals.redeemed,
        customers = input.customers.len(),
        product_lines = input.products.len(),
        gift_cards_sold = input.gift_cards.len(),
        gift_cards_redeemed = input.gift_card_redemptions.len(),
        "invoice created"
    );

    Ok(CreatedInvoice {
        id: invoice_id,
        total_price: totals.total,
        gift_card_redeemed: totals.redeemed,
        gift_cards,
    })
}

/// One garment's line on a repair invoice.
pub struct RepairLineInput {
    pub description: String,
    pub charge: f64,
}

/// Where a repair invoice is issued and collected (the branch handling the
/// repair, or else copied from the sale it repairs), plus one line per garment
/// brought back. A repair is always a pickup.
pub struct RepairInvoiceInput<'a> {
    pub customer_id: Uuid,
    pub branch_id: Option<Uuid>,
    pub issuing_branch_id: Option<Uuid>,
    pub lines: &'a [RepairLineInput],
    pub actor: &'a str,
}

pub struct CreatedRepairInvoice {
    pub invoice_id: Uuid,
    pub invoice_number: i64,
    /// The new lines, in the order they were given.
    pub item_ids: Vec<Uuid>,
}

/// A branch chosen to handle a repair must be active and receive orders,
/// the same rule as a newly chosen collection branch on a sale.
pub async fn validate_repair_branch(
    tx: &mut sqlx::PgTransaction<'_>,
    branch_id: Uuid,
) -> Result<(), AppError> {
    if repository::invoice_location_usable(tx, branch_id, true, None).await? {
        Ok(())
    } else {
        Err(AppError::BadRequest(
            "choose an active branch that receives orders for the repair".into(),
        ))
    }
}

fn validate_repair_charge(charge: f64) -> Result<f64, AppError> {
    if !charge.is_finite() || charge < 0.0 {
        return Err(AppError::BadRequest("repair charge is invalid".into()));
    }
    Ok(round2(charge))
}

/// Issues one invoice for everything a customer brought back, free repairs
/// included, and queues it for the customer. Prices are VAT-inclusive like
/// every other invoice, so the total is the sum of the charges and VAT is
/// extracted from it.
pub async fn create_repair_invoice(
    tx: &mut sqlx::PgTransaction<'_>,
    state: &AppState,
    input: RepairInvoiceInput<'_>,
) -> Result<CreatedRepairInvoice, AppError> {
    if input.lines.is_empty() {
        return Err(AppError::BadRequest(
            "a repair invoice needs at least one garment".into(),
        ));
    }
    let charges = input
        .lines
        .iter()
        .map(|line| validate_repair_charge(line.charge))
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(branch) = input.issuing_branch_id.or(input.branch_id) {
        crate::features::branch_closing::ensure_open(state, tx, branch).await?;
    }
    let vat_rate = state.vat_rate()?;
    let totals = breakdown(
        charges.iter().sum(),
        0.0,
        0.0,
        DiscountUnit::Amount,
        0.0,
        vat_rate,
        0.0,
    );
    let created = repository::insert_invoice_header(
        tx,
        &repository::InvoiceHeader {
            kind: "repair",
            target_date: None,
            branch_id: input.branch_id,
            discount: 0.0,
            discount_unit: "amount",
            total_price: totals.total,
            customer_id: Some(input.customer_id),
            gift_card_redeemed: 0.0,
            urgent_charge: 0.0,
            // Repairs are always collected in person; there is no delivery.
            collection_method: "pickup",
            actor: input.actor,
            vat_rate,
            taxable_amount: totals.taxable,
            vat_amount: totals.vat,
            issuing_branch_id: input.issuing_branch_id,
            delivery_charge: 0.0,
        },
    )
    .await?;
    let mut item_ids = Vec::with_capacity(input.lines.len());
    for (line, charge) in input.lines.iter().zip(charges) {
        item_ids
            .push(repository::insert_repair_item(tx, created.id, &line.description, charge).await?);
    }
    crate::features::notifications::repository::request_notification(
        tx, created.id, "invoice", None,
    )
    .await?;
    Ok(CreatedRepairInvoice {
        invoice_id: created.id,
        invoice_number: created.invoice_number,
        item_ids,
    })
}

/// Changes what one garment costs and re-totals the invoice. The invoice has
/// already been issued, so this is only allowed while nothing has been
/// credited and the new total still covers what was paid. The customer is
/// sent the corrected invoice.
pub async fn reprice_repair_line(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    item_id: Uuid,
    charge: f64,
    description: &str,
) -> Result<(), AppError> {
    let charge = validate_repair_charge(charge)?;
    let locked = repository::lock_invoice(tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;
    if locked.kind != "repair" {
        return Err(AppError::BadRequest("this is not a repair invoice".into()));
    }
    let settled = crate::features::returns::repository::settlement(tx, invoice_id).await?;
    if settled.amount_credited > 0.0 {
        return Err(AppError::BadRequest(
            "a garment on this repair invoice was cancelled, so its prices can no longer change"
                .into(),
        ));
    }
    // A settled invoice is final: raising the price would reopen a balance on a
    // document the customer already paid in full.
    let price_changes = round2(repository::repair_line_total(tx, item_id).await?) != charge;
    if price_changes
        && settled.amount_paid > 0.0
        && round2(settled.amount_paid) >= round2(settled.net_total)
    {
        return Err(AppError::BadRequest(
            "this repair invoice is already paid, so its price can no longer change".into(),
        ));
    }
    repository::reprice_repair_line(tx, item_id, description, charge).await?;
    let total = round2(repository::repair_lines_total(tx, invoice_id).await?);
    if settled.amount_paid > total {
        return Err(AppError::BadRequest(
            "this price would put the invoice below what has already been paid".into(),
        ));
    }
    let totals = breakdown(
        total,
        0.0,
        0.0,
        DiscountUnit::Amount,
        0.0,
        locked.vat_rate,
        0.0,
    );
    repository::set_invoice_money(tx, invoice_id, totals.total, totals.taxable, totals.vat).await?;
    crate::features::notifications::repository::request_notification(
        tx, invoice_id, "invoice", None,
    )
    .await?;
    Ok(())
}

/// Cancels one garment's line by crediting it, which lowers the invoice's
/// balance and keeps the issued document on record. Refused when what has been
/// paid would exceed the remaining total: that needs a refund, not a silent
/// credit.
pub async fn void_repair_line(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    item_id: Uuid,
    repair_id: Uuid,
    actor: &str,
) -> Result<(), AppError> {
    use sha2::{Digest, Sha256};

    let locked = repository::lock_invoice(tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;
    if locked.kind != "repair" {
        return Err(AppError::BadRequest("this is not a repair invoice".into()));
    }
    let line = repository::repair_line_total(tx, item_id).await?;
    let settled = crate::features::returns::repository::settlement(tx, invoice_id).await?;
    if round2(settled.net_amount_paid) > round2(settled.net_total - line) {
        return Err(AppError::BadRequest(
            "a repair that has been paid for cannot be cancelled".into(),
        ));
    }
    let hash = Sha256::digest(format!("repair.cancel.v1:{repair_id}").as_bytes());
    repository::insert_repair_cancellation(
        tx,
        invoice_id,
        repair_id,
        item_id,
        &hash[..],
        line,
        actor,
    )
    .await?;
    Ok(())
}

/// Reads one invoice as the values it was entered with, for the edit form.
pub async fn get_invoice_for_edit(
    state: &AppState,
    invoice_id: Uuid,
) -> Result<InvoiceEdit, AppError> {
    let mut tx = state.db().begin().await?;
    let adjusted = returns_repository::has_adjustments(&mut tx, invoice_id).await?;
    tx.commit().await?;
    if adjusted {
        return Err(AppError::BadRequest(
            "an invoice with returns or refunds cannot be edited".into(),
        ));
    }
    repository::fetch_invoice_edit(state, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))
}

/// The invoice's chronological history: creation, field-level edits, and the
/// payments, collections, returns and refunds already recorded in their own
/// ledgers. Edit diffs come from `invoice_edit_events`; the money events are
/// merged from the existing tables rather than duplicated.
pub async fn invoice_history(
    state: &AppState,
    invoice_id: Uuid,
) -> Result<Vec<super::history::InvoiceHistoryEntry>, AppError> {
    use super::history::InvoiceHistoryEntry;

    let mut tx = state.db().begin().await?;
    // One snapshot for every source below: an undo committed between two reads
    // would otherwise show its collection twice.
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let Some((created_at, created_by)) = repository::invoice_created(&mut tx, invoice_id).await?
    else {
        return Err(AppError::NotFound(format!(
            "invoice {invoice_id} not found"
        )));
    };
    let mut entries = vec![InvoiceHistoryEntry::Created {
        at: created_at,
        actor: created_by,
    }];

    for event in repository::list_edit_events(&mut tx, invoice_id).await? {
        if event.event_type == "edited" {
            entries.push(InvoiceHistoryEntry::Edited {
                id: event.id,
                at: event.occurred_at,
                actor: event.actor,
                changes: event.changes.0,
                total_before: event.total_before,
                total_after: event.total_after,
            });
        }
    }
    let payments = repository::list_payments(&mut *tx, invoice_id).await?;
    let corrections = repository::list_payment_corrections(&mut tx, invoice_id).await?;
    entries.extend(super::history::payment_entries(payments, corrections));
    for order in repository::collected_orders(&mut tx, invoice_id).await? {
        entries.push(InvoiceHistoryEntry::Collection {
            order_id: order.order_id,
            order_number: order.order_number,
            at: order.collected_at,
        });
    }
    // Undoing clears the order's own collection time, so the reversed
    // collection is shown from the copy the undo kept.
    for undo in repository::collection_undos(&mut tx, invoice_id).await? {
        if let Some(at) = undo.collected_at {
            entries.push(InvoiceHistoryEntry::Collection {
                order_id: undo.order_id,
                order_number: undo.order_number,
                at,
            });
        }
        entries.push(InvoiceHistoryEntry::Uncollection {
            id: undo.id,
            order_id: undo.order_id,
            order_number: undo.order_number,
            at: undo.occurred_at,
            actor: undo.actor,
            reason: undo.reason,
        });
    }
    for record in returns_repository::history(&mut tx, invoice_id).await? {
        entries.push(InvoiceHistoryEntry::Return {
            id: record.id,
            at: record.created_at,
            actor: record.created_by,
            return_kind: record.kind,
            reason: record.reason,
            amount: record.amount,
            lines: record.lines.0,
        });
    }
    for refund in returns_repository::refunds(&mut tx, invoice_id).await? {
        entries.push(InvoiceHistoryEntry::Refund {
            id: refund.id,
            at: refund.created_at,
            actor: refund.created_by,
            reason: refund.reason,
            amount: refund.amount,
            payment_type: refund.payment_type,
            gift_card_code: refund.gift_card_code,
        });
    }
    tx.commit().await?;

    entries.sort_by_key(|entry| entry.occurred_at());
    Ok(entries)
}

/// Rebuilds an invoice from a fresh copy of the create input: the old lines
/// are torn down (stock restored, tender paid back, sold cards deleted) and
/// the new lines go through the same writers as creation.
///
/// The ledger is left alone — an edit never touches money, so an invoice
/// carrying an advance stays editable. What is checked instead is that the
/// money already taken still fits the rebuilt total.
///
/// Production is no longer a hard stop: stage progress, assignments, repairs,
/// readiness and the garment's quotable number are carried onto the rebuilt
/// rows. Removing a garment that already has production records is refused,
/// and a collected order still blocks the whole edit. Every successful edit
/// records a field-level diff in the invoice's history.
///
/// The stock the old lines took is handed back and the new lines take theirs
/// again, all recorded as `sale_edit` movements attributed to `actor`.
pub async fn update_invoice(
    state: &AppState,
    invoice_id: Uuid,
    mut input: CreateInvoiceInput,
    actor: impl Into<Actor>,
    may_edit_started_work: bool,
) -> Result<CreatedInvoice, AppError> {
    let stock_actor: Actor = actor.into();
    let actor = stock_actor.id().unwrap_or_default();
    let stock = StockContext::new(Reason::SaleEdit, &stock_actor).invoice(invoice_id);
    // Anything the form sends back for the ledger is ignored: payments are
    // taken through the collect and payments endpoints, never smuggled in
    // through an edit. Clearing before validate() also keeps the up-front
    // overpay check — meant for creation — from firing on money that is
    // already legitimately held.
    input.payments = Vec::new();
    let mut tx = state.db().begin().await?;
    lock_customer_numbers_if_needed(&mut tx, &input).await?;
    resolve_new_buyer(&mut tx, &mut input).await?;
    let locked = repository::lock_invoice(&mut tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;
    if locked.kind != "sale" {
        return Err(AppError::BadRequest(
            "repair invoices cannot be edited through the invoice rebuild flow".into(),
        ));
    }
    normalize_fulfilment(&mut input);
    validate_invoice_locations(&mut tx, &input, Some(invoice_id)).await?;
    validate_expected_vat(input.expected_vat_rate, locked.vat_rate)?;
    let saved: HashMap<_, _> = repository::saved_order_prices(&mut tx, invoice_id)
        .await?
        .into_iter()
        .map(|line| (line.id, line))
        .collect();
    let items: HashMap<_, _> = repository::original_item_ids(&mut tx, invoice_id)
        .await?
        .into_iter()
        .collect();
    validate_original_ids(&input, &saved, &items)?;
    resolve_order_prices(
        &mut tx,
        &mut input,
        state.urgent_charge_rule()?,
        state.customer_material_base_price()?,
        &saved,
    )
    .await?;
    let saved_packages = repository::edit_packages(&mut *tx, invoice_id).await?;
    let sold_packages =
        packages::resolve_packages(&mut tx, &mut input, &saved_packages, &saved).await?;
    resolve_delivery_charge(&mut input, state.delivery_charge()?, Some(&locked))?;
    validate(&input)?;

    let totals = compute_totals(&input, locked.vat_rate, 0.0);

    // invoice_date stays immutable — only target_date (inside input) is
    // rewritten by update_invoice_header. Expiry is re-checked against the
    // original creation date, so an edit days later doesn't fail on a card
    // that was valid at sale time.

    // The money already taken has to fit the rebuilt total: shrinking the
    // lines below what the customer already paid would leave the ledger
    // overpaying the invoice, with no payment row to blame for it.
    if returns_repository::has_adjustments(&mut tx, invoice_id).await? {
        return Err(AppError::BadRequest(
            "an invoice with returns or refunds cannot be edited".into(),
        ));
    }
    let kept = repository::sum_payments(&mut tx, invoice_id).await?;
    validate_kept_payments(kept, totals.total, totals.redeemed)?;

    if repository::invoice_has_collected_orders(&mut tx, invoice_id).await? {
        return Err(AppError::BadRequest(
            "this invoice has collected orders and cannot be edited".to_string(),
        ));
    }

    // Capture the production/readiness facts and the pre-edit snapshot before
    // anything is torn down, so they can be carried onto the rebuilt rows and
    // diffed for the history entry.
    let lifecycle = repository::order_lifecycle(&mut tx, invoice_id).await?;
    // Once the workshop has started on a garment, changing the sale under it
    // is a manager's call: the edit is carried onto the work already done, so
    // a mistake here means work redone or a garment made to the wrong spec.
    if !may_edit_started_work && lifecycle.iter().any(|row| row.has_production) {
        return Err(AppError::Forbidden(
            "production has started on this invoice; only a manager can edit it".into(),
        ));
    }
    let stage_rows = repository::stage_progress_rows(&mut tx, invoice_id).await?;
    let assignment_rows = repository::assignment_rows(&mut tx, invoice_id).await?;
    let payment_links = repository::order_payment_links(&mut tx, invoice_id).await?;
    let before = repository::fetch_invoice_edit_conn(&mut *tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;

    // A garment that already has work recorded (or a payment tied to it) cannot
    // be dropped by an edit — its history would be orphaned. Kept garments are
    // matched by the original id the form sends back.
    let kept_order_ids: HashSet<Uuid> = input
        .customers
        .iter()
        .flat_map(|customer| customer.orders.iter())
        .filter_map(|order| order.original_order_id)
        .collect();
    let payment_order_ids: HashSet<Uuid> = payment_links
        .iter()
        .map(|(_, order_id)| *order_id)
        .collect();
    for row in &lifecycle {
        if kept_order_ids.contains(&row.order_id) {
            continue;
        }
        if row.has_production || payment_order_ids.contains(&row.order_id) {
            return Err(AppError::BadRequest(format!(
                "garment #{} already has production records and cannot be removed",
                row.order_number
            )));
        }
    }

    // Everything the rebuild is about to tear down.
    let order_lines = repository::old_order_lines(&mut tx, invoice_id).await?;
    let product_lines = repository::old_product_lines(&mut tx, invoice_id).await?;
    let repaired_lines = repository::repaired_product_lines(&mut tx, invoice_id).await?;
    let material_lines = repository::old_material_lines(&mut tx, invoice_id).await?;
    let gift_sales = repository::old_gift_card_sales(&mut tx, invoice_id).await?;
    let redemptions = repository::old_redemptions(&mut tx, invoice_id).await?;
    let measurement_refs = repository::old_measurement_refs(&mut tx, invoice_id).await?;

    // Gift cards first: lock every card this invoice touched so a till
    // redemption can't land between the spent-check and the reversal, then
    // refuse the edit if a card this invoice sold has been spent anywhere —
    // a spent card belongs to two invoices' histories and can neither be
    // deleted nor re-issued.
    let mut card_ids: Vec<Uuid> = gift_sales.iter().map(|sale| sale.gift_card_id).collect();
    card_ids.extend(redemptions.iter().map(|redemption| redemption.gift_card_id));
    card_ids.sort();
    card_ids.dedup();
    if !card_ids.is_empty() {
        repository::lock_gift_cards(&mut tx, &card_ids).await?;
    }
    for sale in &gift_sales {
        let sent = repository::sold_card_has_deliveries(&mut tx, sale.gift_card_id).await?;
        if sent {
            return Err(AppError::BadRequest(format!(
                "gift card {} has been approved for delivery and the invoice cannot be rebuilt",
                sale.code
            )));
        }
        if repository::sold_card_was_used(&mut tx, sale.gift_card_id).await? {
            return Err(AppError::BadRequest(format!(
                "gift card {} has already been used and the invoice cannot be edited",
                sale.code
            )));
        }
    }
    for redemption in &redemptions {
        repository::refund_gift_card(&mut tx, redemption.gift_card_id, redemption.amount).await?;
    }

    // Every item the edit hands stock back to or takes it from, locked before
    // the first stock row is.
    let (mut material_ids, mut product_ids) = input_stock_items(&input);
    material_ids.extend(order_lines.iter().filter_map(|line| line.material_id));
    material_ids.extend(material_lines.iter().filter_map(|line| line.material_id));
    product_ids.extend(product_lines.iter().filter_map(|line| line.product_id));
    lock_stock_items(&mut tx, material_ids, product_ids).await?;

    // Hand back what the old lines consumed. The locations are nullable in the
    // schema for legacy rows; a missing one has no stock row to restore to, so
    // it is skipped rather than failing the edit.
    for line in &order_lines {
        if let (Some(material_id), Some(branch_id)) =
            (line.material_id, line.material_stock_branch_id)
        {
            repository::restore_material_stock(
                &mut tx,
                material_id,
                branch_id,
                line.material_amount,
                &stock,
            )
            .await?;
        }
    }
    for line in &material_lines {
        if let (Some(material_id), Some(branch_id)) = (line.material_id, line.branch_id) {
            repository::restore_material_stock(
                &mut tx,
                material_id,
                branch_id,
                line.quantity,
                &stock,
            )
            .await?;
        }
    }
    for line in &product_lines {
        if let (Some(product_id), Some(branch_id)) = (line.product_id, line.branch_id) {
            repository::restore_product_stock(
                &mut tx,
                product_id,
                branch_id,
                line.quantity,
                &stock,
            )
            .await?;
        }
    }

    // Rebuild order and retail lines, retaining all measurement history.
    // Production rows reference orders without ON DELETE, so they are lifted
    // off first and re-inserted against the rebuilt rows below. Sold gift cards
    // go once the spent-check above has cleared them.
    repository::delete_stage_progress(&mut tx, invoice_id).await?;
    repository::delete_assignments(&mut tx, invoice_id).await?;
    // An order's repairs need no carrying: one can only be opened on a collected
    // garment, and a collected garment already refused this edit above. A
    // product's are moved onto its rebuilt line below.
    repository::delete_redemptions(&mut tx, invoice_id).await?;
    repository::delete_orders(&mut tx, invoice_id).await?;
    repository::delete_items(&mut tx, invoice_id).await?;
    repository::delete_invoice_packages(&mut tx, invoice_id).await?;
    let sold_ids: Vec<Uuid> = gift_sales.iter().map(|sale| sale.gift_card_id).collect();
    if !sold_ids.is_empty() {
        repository::delete_gift_cards(&mut tx, &sold_ids).await?;
    }

    // Measurements are customer history, including records created before
    // this invoice. Reuse unchanged snapshots, append changed values, and
    // retain records even when their customer block has been removed.
    let package_ids = packages::insert_packages(&mut tx, invoice_id, &sold_packages).await?;
    // Packages are inserted in input order, so each kept one pairs with its id.
    let package_identity: HashMap<Uuid, Uuid> = input
        .packages
        .iter()
        .zip(&package_ids)
        .filter_map(|(line, new_id)| line.original_package_id.map(|old| (*new_id, old)))
        .collect();
    let mut order_identity: HashMap<Uuid, Uuid> = HashMap::new();
    for customer in &input.customers {
        let customer_id = resolve_customer_id(&mut tx, customer).await?;
        let old_ids: Vec<Uuid> = measurement_refs
            .iter()
            .filter(|reference| reference.customer_id == customer_id)
            .map(|reference| reference.measurement_id)
            .collect();
        let measurement_id =
            resolve_measurement(&mut tx, customer_id, &customer.measurement, &old_ids).await?;
        for (new_id, original_id) in write_customer_orders(
            &mut tx,
            invoice_id,
            measurement_id,
            &customer.orders,
            &package_ids,
            &stock,
        )
        .await?
        {
            if let Some(original_id) = original_id {
                order_identity.insert(new_id, original_id);
            }
        }
    }

    let mut item_identity: HashMap<Uuid, Uuid> = HashMap::new();
    for (new_id, original_id) in
        write_product_lines(&mut tx, invoice_id, &input.products, &package_ids, &stock).await?
    {
        if let Some(original_id) = original_id {
            item_identity.insert(new_id, original_id);
        }
    }
    for (new_id, original_id) in
        write_material_lines(&mut tx, invoice_id, &input.materials, &stock).await?
    {
        if let Some(original_id) = original_id {
            item_identity.insert(new_id, original_id);
        }
    }

    // A premade product can be in repair from the moment it is sold, and its
    // repair must keep naming the piece the customer bought.
    for line in &repaired_lines {
        let rebuilt: Vec<Uuid> = match line.invoice_package_id {
            None => item_identity
                .iter()
                .filter_map(|(new_id, old_id)| (*old_id == line.item_id).then_some(*new_id))
                .collect(),
            Some(old_package) => {
                let kept = package_identity
                    .iter()
                    .find_map(|(new_id, old_id)| (*old_id == old_package).then_some(*new_id));
                match kept {
                    Some(package) => {
                        repository::package_product_lines(&mut tx, package, line).await?
                    }
                    None => Vec::new(),
                }
            }
        };
        let carried = repository::carry_product_repairs(&mut tx, line, &rebuilt).await?;
        if !carried {
            return Err(AppError::BadRequest(format!(
                "{} has a repair, so it cannot be removed, swapped or reduced below the pieces in repair",
                line.description
            )));
        }
    }

    // Carry production records and lifecycle facts onto the kept garments. The
    // rows are restored while the rebuilt order is still pending, then the
    // saved readiness state is reapplied last so the readiness triggers do not
    // immediately reset it.
    let lifecycle_by_old: HashMap<Uuid, &repository::OrderLifecycle> =
        lifecycle.iter().map(|row| (row.order_id, row)).collect();
    let old_to_new: HashMap<Uuid, Uuid> = order_identity
        .iter()
        .map(|(new_id, old_id)| (*old_id, *new_id))
        .collect();
    for (new_id, old_id) in &order_identity {
        for row in &stage_rows {
            if row.order_id == *old_id {
                repository::restore_stage_progress(&mut tx, row, *new_id).await?;
            }
        }
        for row in &assignment_rows {
            if row.order_id == *old_id {
                repository::restore_assignment(&mut tx, row, *new_id).await?;
            }
        }
        if let Some(saved) = lifecycle_by_old.get(old_id) {
            repository::carry_order_lifecycle(&mut tx, *new_id, saved).await?;
        }
    }
    for (payment_id, old_order_id) in &payment_links {
        if let Some(new_id) = old_to_new.get(old_order_id) {
            repository::remap_payment_order(&mut tx, *payment_id, *new_id).await?;
        }
    }

    // Only this invoice's previously issued codes can survive an edit.
    for card in &mut input.gift_cards {
        card.code = gift_cards_service::normalize_code(&card.code)
            .ok()
            .and_then(|code| gift_sales.iter().find(|sale| sale.code == code))
            .map(|sale| sale.code.clone())
            .unwrap_or_default();
    }
    let gift_cards = write_gift_card_sales(
        &mut tx,
        invoice_id,
        input.customer_id,
        &input.gift_cards,
        &state.notifications().default_region,
    )
    .await?;

    let prepaid_amount = write_redemptions(
        &mut tx,
        invoice_id,
        locked.invoice_date.date_naive(),
        &input.gift_card_redemptions,
        &redemptions
            .iter()
            .map(|r| r.gift_card_id)
            .collect::<Vec<_>>(),
    )
    .await?;

    let totals = compute_totals(&input, locked.vat_rate, prepaid_amount);

    repository::update_invoice_header(
        &mut tx,
        invoice_id,
        &input,
        totals.total,
        totals.redeemed,
        totals.urgent_charge,
        totals.taxable,
        totals.vat,
    )
    .await?;

    // Record the field-level diff between the captured pre-edit state and the
    // rebuilt state. Rebuilt rows carry new ids, so the identity maps fold them
    // back to the original ids the diff matches lines on.
    let after = repository::fetch_invoice_edit_conn(&mut *tx, invoice_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("invoice {invoice_id} not found")))?;
    let identity = super::history::EditIdentity {
        orders: order_identity,
        items: item_identity,
        packages: package_identity,
    };
    let changes = super::history::diff_invoice_edits(&before, &after, &identity);
    repository::insert_edit_event(
        &mut tx,
        invoice_id,
        "edited",
        Some(actor),
        &changes,
        Some(locked.total_price),
        Some(totals.total),
    )
    .await?;

    crate::features::notifications::repository::request_notification(
        &mut tx, invoice_id, "invoice", None,
    )
    .await?;

    tx.commit().await?;

    tracing::info!(
        invoice_id = %invoice_id,
        total = totals.total,
        gift_card_redeemed = totals.redeemed,
        customers = input.customers.len(),
        product_lines = input.products.len(),
        gift_cards_sold = input.gift_cards.len(),
        gift_cards_redeemed = input.gift_card_redemptions.len(),
        changed_fields = changes.len(),
        "invoice updated"
    );

    Ok(CreatedInvoice {
        id: invoice_id,
        total_price: totals.total,
        gift_card_redeemed: totals.redeemed,
        gift_cards,
    })
}
