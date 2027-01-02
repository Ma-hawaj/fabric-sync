use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec, SearchReference, SearchSpec},
    state::AppState,
};

use super::history::FieldChange;

use super::types::{
    CreateInvoiceInput, CreateMaterialLineInput, CreateOrderInput, CreateProductLineInput,
    InvoiceDetailLine, InvoiceDetailPackage, InvoiceEdit, InvoiceEditCustomer,
    InvoiceEditGiftCardLine, InvoiceEditMaterialLine, InvoiceEditOrder, InvoiceEditPackage,
    InvoiceEditPackageFamily, InvoiceEditPackageProduct, InvoiceEditProductLine,
    InvoiceEditRedemption, InvoiceLineKind, InvoiceListItem, InvoiceParty, InvoicePayment,
    InvoiceRecord, InvoiceRedemptionLine, OrderDesignValues, PaymentCorrectionRecord,
    RecordPaymentInput,
};
use crate::features::customers::types::CreateMeasurementInput;

/// Everything `GET /invoices/:id` reads, before the totals are worked out.
pub struct InvoiceDetailRows {
    pub packages: Vec<InvoiceDetailPackage>,
    pub invoice: InvoiceRecord,
    pub lines: Vec<InvoiceDetailLine>,
    pub redemptions: Vec<InvoiceRedemptionLine>,
}

#[derive(sqlx::FromRow)]
pub struct VoucherAccounting {
    pub prepaid_amount: f64,
    pub document_kind: String,
    pub sales_amount: f64,
}

/// Read merchandise sales, prepaid value, and document kind from saved invoice figures.
pub async fn voucher_accounting(
    db: &sqlx::PgPool,
    invoice_id: Uuid,
) -> Result<VoucherAccounting, sqlx::Error> {
    sqlx::query_as("SELECT prepaid_amount::float8 AS prepaid_amount, document_kind, sales_amount::float8 AS sales_amount FROM invoice_voucher_accounting WHERE invoice_id=$1")
        .bind(invoice_id).fetch_one(db).await
}

/// Check for the gift-card sale line that establishes prepaid VAT for redemption.
pub async fn voucher_has_sale_invoice(
    tx: &mut sqlx::PgTransaction<'_>,
    gift_card_id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM invoice_items WHERE gift_card_id=gift_card_original_id($1) AND kind='gift_card')",
    )
    .bind(gift_card_id)
    .fetch_one(&mut **tx)
    .await
}

/// Finalize the tax figures after resolving the redeemed cards' provenance.
/// This runs in the invoice transaction before any document can be read.
pub async fn update_tax_snapshot(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    taxable: f64,
    vat: f64,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE invoices SET taxable_amount=$2::float8, vat_amount=$3::float8 WHERE id=$1")
        .bind(invoice_id)
        .bind(taxable)
        .bind(vat)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// The made-to-measure specification, as one line of prose. Every field is
/// optional and most orders set only some, so the blanks are dropped rather
/// than printed as empty labels.
fn order_specification(
    thobe_type: Option<String>,
    f_pocket: Option<String>,
    s_pocket: Option<String>,
    collar: Option<String>,
    sleeve: Option<String>,
    patti: Option<String>,
    emd: Option<String>,
    more_details: Option<String>,
) -> Option<String> {
    let parts: Vec<String> = [
        ("Thobe", thobe_type),
        ("Pocket", f_pocket),
        ("Side pocket", s_pocket),
        ("Collar", collar),
        ("Sleeve", sleeve),
        ("Patti", patti),
        ("EMD", emd),
        ("Note", more_details),
    ]
    .into_iter()
    .filter_map(|(label, value)| {
        value
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .map(|value| format!("{label}: {value}"))
    })
    .collect();

    (!parts.is_empty()).then(|| parts.join(" · "))
}

/// Assemble invoice party, saved pricing, merchandise/card/repair lines, and redemption records.
pub async fn fetch_invoice_detail(
    state: &AppState,
    invoice_id: Uuid,
) -> Result<Option<InvoiceDetailRows>, sqlx::Error> {
    // One snapshot for every query below: an edit committing between two of
    // them would otherwise pair old lines with new package ids, and the
    // printed invoice would drop the lines that match neither.
    let mut tx = state.db().begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let Some(invoice) = sqlx::query!(
        r#"
        SELECT
            i.kind AS "kind!",
            i.id,
            i.invoice_number,
            i.invoice_date,
            i.target_date,
            i.issuing_branch_name,
            i.urgent_charge::float8 AS "urgent_charge!",
            i.delivery_charge::float8 AS "delivery_charge!",
            i.collection_method,
            i.created_at,
            i.created_by,
            i.discount::float8 AS "discount!",
            i.discount_unit,
            -- Money state is derived from the ledger: the table stores only
            -- the total, so the paid sum, the status and the latest method
            -- are worked out here. The NUMERIC arithmetic stays exact —
            -- nothing is rounded until the service layer.
            balance.amount_paid::float8 AS "amount_paid!",
            balance.payment_status AS "payment_status!",
            method.payment_type AS "payment_method?",
            -- Goods receipt is separate from money: true once no order on
            -- the invoice is still pending collection. A retail-only invoice
            -- has no orders, so there is nothing to collect.
            collection.order_count = collection.collected_order_count AS "collected!",
            collection.order_count AS "order_count!",
            collection.collected_order_count AS "collected_order_count!",
            -- The latest collection across the invoice's tailoring lines
            -- (see the list query's `agg` lateral for the same derivation).
            collection.last_collected_at AS "last_collected_at?",
            i.total_price::float8 AS "total_price!",
            i.vat_rate::float8 AS "vat_rate!",
            i.taxable_amount::float8 AS "taxable_amount!",
            i.vat_amount::float8 AS "vat_amount!",
            i.gift_card_redeemed::float8 AS "gift_card_redeemed!",
            balance.amount_credited::float8 AS "amount_credited!",
            balance.cash_refunded::float8 AS "cash_refunded!",
            balance.gift_card_refunded::float8 AS "gift_card_refunded!",
            balance.net_total::float8 AS "net_total!",
            balance.net_amount_paid::float8 AS "net_amount_paid!",
            balance.net_gift_card_redeemed::float8 AS "net_gift_card_redeemed!",
            balance.balance_due::float8 AS "balance_due!",
            balance.refund_due::float8 AS "refund_due!",
            (EXISTS(SELECT 1 FROM invoice_returns WHERE invoice_id = i.id)
             OR EXISTS(SELECT 1 FROM invoice_refunds WHERE invoice_id = i.id)) AS "has_adjustments!",
            -- The `?` suffixes are for sqlx: it reads nullability off the
            -- column definition, which says NOT NULL, and can't see that a
            -- LEFT JOIN may not match.
            CASE WHEN i.collection_method = 'pickup' THEN b.name END AS "branch_name?",
            c.id AS "buyer_id?",
            c.customer_number AS "buyer_number?",
            c.name AS "buyer_name?",
            c.mobile_no AS "buyer_mobile_no?",
            c.address AS "buyer_address?"
        FROM invoices i
        LEFT JOIN branch b ON b.id = i.branch_id
        LEFT JOIN customers c ON c.id = i.customer_id
        LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE oc.outcome <> 'cancelled') AS order_count,
                   count(*) FILTER (WHERE status = 'collected') AS collected_order_count,
                   max(collected_at) AS last_collected_at
            FROM orders o JOIN order_outcomes oc ON oc.order_id = o.id WHERE o.invoice_id = i.id
        ) collection ON true
        LEFT JOIN invoice_balances balance ON balance.invoice_id = i.id
        LEFT JOIN LATERAL (
            SELECT payment_type
            FROM invoice_payments
            WHERE invoice_id = i.id
            ORDER BY paid_at DESC, id DESC
            LIMIT 1
        ) method ON true
        WHERE i.id = $1
        "#,
        invoice_id,
    )
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(None);
    };

    // Tailoring lines. Ordered by id, which is uuidv7, so lines print in the
    // order they were entered on the form.
    let orders = sqlx::query!(
        r#"
        SELECT
            o.id AS order_id,
            c.id AS customer_id,
            c.customer_number,
            o.invoice_package_id,
            c.name AS customer_name,
            c.mobile_no AS customer_mobile_no,
            c.address AS customer_address,
            CASE WHEN o.material_source = 'customer'
                THEN 'Customer material: ' || o.customer_material_description
                ELSE COALESCE(mat.name, 'Unknown material') END AS "material_name!",
            COALESCE(mat.unit, 'meters') AS "material_unit!",
            o.material_amount::float8 AS "material_amount!",
            o.price::float8 AS "price!",
            o.is_urgent,
            o.urgent_charge::float8 AS "urgent_charge!",
            o.thobe_type,
            o.f_pocket,
            o.s_pocket,
            o.collar,
            o.sleeve,
            o.patti,
            o.emd,
            o.more_details
        FROM orders o
        JOIN measurements m ON m.id = o.measurement_id
        JOIN customers c ON c.id = m.customer_id
        LEFT JOIN materials mat ON mat.id = o.material_id
        WHERE o.invoice_id = $1
        ORDER BY o.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *tx)
    .await?;

    let items = sqlx::query!(
        r#"
        SELECT
            id,
            kind,
            invoice_package_id,
            unit,
            description,
            quantity::float8 AS "quantity!",
            unit_price::float8 AS "unit_price!",
            line_total::float8 AS "line_total!"
        FROM invoice_items
        WHERE invoice_id = $1
        ORDER BY id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *tx)
    .await?;

    let redemptions = sqlx::query!(
        r#"
        SELECT g.code, r.amount::float8 AS "amount!"
        FROM gift_card_redemptions r
        JOIN gift_cards g ON g.id = r.gift_card_id
        WHERE r.invoice_id = $1
        ORDER BY r.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *tx)
    .await?;

    let mut lines: Vec<InvoiceDetailLine> = orders
        .into_iter()
        .map(|row| {
            // The document needs the per-slot values to render chips and the
            // REST payload a single joined string (order_specification), so
            // build both from one source of truth rather than copying.
            let design_values = OrderDesignValues {
                thobe_type: row.thobe_type,
                collar: row.collar,
                sleeve: row.sleeve,
                f_pocket: row.f_pocket,
                s_pocket: row.s_pocket,
                patti: row.patti,
                emd: row.emd,
                more_details: row.more_details,
            };
            InvoiceDetailLine {
                kind: InvoiceLineKind::Order,
                is_urgent: row.is_urgent,
                urgent_charge: row.urgent_charge,
                order_id: Some(row.order_id),
                item_id: None,
                package_id: row.invoice_package_id,
                description: row.material_name,
                detail: order_specification(
                    design_values.thobe_type.clone(),
                    design_values.f_pocket.clone(),
                    design_values.s_pocket.clone(),
                    design_values.collar.clone(),
                    design_values.sleeve.clone(),
                    design_values.patti.clone(),
                    design_values.emd.clone(),
                    design_values.more_details.clone(),
                ),
                customer: Some(InvoiceParty {
                    customer_id: Some(row.customer_id),
                    customer_number: Some(row.customer_number),
                    name: row.customer_name,
                    mobile_no: row.customer_mobile_no,
                    address: row.customer_address,
                }),
                quantity: row.material_amount,
                unit: Some(row.material_unit),
                // An order is priced as a whole line, not per metre, so there is
                // no per-unit figure to print: the material amount is what was
                // consumed, not what was charged for.
                unit_price: row.price,
                line_total: row.price,
                taxable: true,
                design_values: Some(design_values),
            }
        })
        .collect();

    lines.extend(items.into_iter().map(|row| {
        let kind = match row.kind.as_str() {
            "gift_card" => InvoiceLineKind::GiftCard,
            "material" => InvoiceLineKind::Material,
            "repair" => InvoiceLineKind::Repair,
            _ => InvoiceLineKind::Product,
        };
        InvoiceDetailLine {
            order_id: None,
            item_id: matches!(kind, InvoiceLineKind::Product).then_some(row.id),
            kind,
            package_id: row.invoice_package_id,
            is_urgent: false,
            urgent_charge: 0.0,
            description: row.description,
            detail: None,
            customer: None,
            quantity: row.quantity,
            unit: row.unit,
            unit_price: row.unit_price,
            line_total: row.line_total,
            taxable: true,
            design_values: None,
        }
    }));

    let packages = sqlx::query_as!(
        InvoiceDetailPackage,
        r#"SELECT id, name, price::float8 AS "price!" FROM invoice_packages
            WHERE invoice_id = $1 ORDER BY id"#,
        invoice_id,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Some(InvoiceDetailRows {
        invoice: InvoiceRecord {
            kind: invoice.kind,
            id: invoice.id,
            invoice_number: invoice.invoice_number,
            date: invoice.invoice_date,
            target_date: invoice.target_date,
            urgent_charge: invoice.urgent_charge,
            delivery_charge: invoice.delivery_charge,
            collection_method: invoice.collection_method,
            created_at: invoice.created_at,
            created_by: invoice.created_by,
            branch_name: invoice.branch_name,
            issuing_branch_name: invoice.issuing_branch_name,
            buyer: invoice
                .buyer_name
                .zip(invoice.buyer_mobile_no)
                .map(|(name, mobile_no)| InvoiceParty {
                    customer_id: invoice.buyer_id,
                    customer_number: invoice.buyer_number,
                    name,
                    mobile_no,
                    address: invoice.buyer_address,
                }),
            discount: invoice.discount,
            discount_unit: invoice.discount_unit,
            payment_status: invoice.payment_status,
            total_price: invoice.total_price,
            vat_rate: invoice.vat_rate,
            taxable_amount: invoice.taxable_amount,
            vat_amount: invoice.vat_amount,
            amount_paid: invoice.amount_paid,
            payment_method: invoice.payment_method,
            collected: invoice.collected,
            order_count: invoice.order_count,
            collected_order_count: invoice.collected_order_count,
            last_collected_at: invoice.last_collected_at,
            gift_card_redeemed: invoice.gift_card_redeemed,
            amount_credited: invoice.amount_credited,
            cash_refunded: invoice.cash_refunded,
            gift_card_refunded: invoice.gift_card_refunded,
            net_total: invoice.net_total,
            net_amount_paid: invoice.net_amount_paid,
            net_gift_card_redeemed: invoice.net_gift_card_redeemed,
            balance_due: invoice.balance_due,
            refund_due: invoice.refund_due,
            has_adjustments: invoice.has_adjustments,
        },
        lines,
        packages,
        redemptions: redemptions
            .into_iter()
            .map(|row| InvoiceRedemptionLine {
                code: row.code,
                amount: row.amount,
            })
            .collect(),
    }))
}

// The laterals already produce one row per invoice, so the shared wrapper's
// `LIMIT` counts invoices. Alongside the JSON the page renders, each aggregate
// also emits a flat form — `customer_names` as text, `material_names` as
// `text[]` — because a JSON array cannot be filtered or sorted on directly and
// those are exactly the columns the invoices table offers a filter for.
//
// Receiving location is the invoice's own branch (`invoices.branch_id`); the
// production locations are the distinct `orders.production_branch_id` names
// across its tailoring lines, aggregated the same way materials are (JSON for
// display, `text[]` for the filter).
// The toolbar's search box: `INV-`/`REP-` pick a series (one numbering per
// kind), `ORD-` the garments, `C-` the customers; a bare number tries them all.
const SEARCH: SearchSpec = SearchSpec {
    references: &[
        SearchReference::one("INV", "invoice_number").when("kind", "sale"),
        SearchReference::one("REP", "invoice_number").when("kind", "repair"),
        SearchReference::many("ORD", "order_numbers"),
        SearchReference::many("C", "customer_numbers"),
    ],
    phones: "customer_mobiles",
    names: "customer_names",
};

const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            i.kind,
            voucher.document_kind,
            voucher.sales_amount::float8 AS sales_amount,
            i.id,
            i.invoice_number,
            i.invoice_date,
            i.created_by,
            i.target_date,
            i.urgent_charge::float8 AS urgent_charge,
            i.collection_method,
            balance.payment_status AS payment_status,
            i.total_price::float8 AS total_price,
            balance.net_total::float8 AS net_total,
            balance.amount_credited::float8 AS amount_credited,
            (balance.cash_refunded + balance.gift_card_refunded)::float8 AS amount_refunded,
            balance.refund_due::float8 AS refund_due,
            balance.net_amount_paid::float8 AS amount_paid,
            balance.balance_due::float8 AS balance_due,
            method.payment_type AS payment_method,
            NOT EXISTS(
                SELECT 1 FROM orders o
                WHERE o.invoice_id = i.id AND o.status <> 'collected'
                  AND NOT EXISTS(SELECT 1 FROM order_cancellations c WHERE c.order_id = o.id)
            ) AS collected,
            -- The latest collection across the invoice's tailoring lines.
            -- NULL until the first order is collected (and on retail-only
            -- invoices, which have no orders at all).
            agg.last_collected_at AS last_collected_at,
            COALESCE(agg.collectible_order_count, 0) AS order_count,
            ready.readiness_status, ready.ready_order_count, ready.pending_order_count, ready.readiness_generation,
            COALESCE(agg.collected_order_count, 0) AS collected_order_count,
            balance.net_gift_card_redeemed::float8 AS gift_card_redeemed,
            CASE WHEN i.collection_method = 'pickup' THEN i.branch_id END AS receiving_location_id,
            CASE WHEN i.collection_method = 'pickup' THEN recv.name END AS receiving_location,
            COALESCE(agg.production_locations, '[]') AS production_locations,
            COALESCE(agg.production_location_names, ARRAY[]::text[]) AS production_location_names,
            COALESCE(agg.item_count, 0) + COALESCE(items.item_count, 0) AS item_count,
            COALESCE(
                agg.customers,
                CASE
                    WHEN ic.id IS NOT NULL THEN json_build_array(jsonb_build_object(
                        'customerId', ic.id,
                        'customerNumber', ic.customer_number,
                        'name', ic.name,
                        'mobileNo', ic.mobile_no
                    ))
                END,
                '[]'
            ) AS customers,
            array_to_json(ARRAY(SELECT DISTINCT unnest(COALESCE(agg.material_names, ARRAY[]::text[]) || COALESCE(items.material_names, ARRAY[]::text[])))) AS materials,
            COALESCE(
                agg.customer_names,
                CASE WHEN ic.id IS NOT NULL THEN ic.name END,
                ''
            ) AS customer_names,
            COALESCE(
                agg.customer_mobiles,
                CASE WHEN ic.id IS NOT NULL THEN ic.mobile_no END,
                ''
            ) AS customer_mobiles,
            -- Customer numbers as text, so the list layer's array overlap
            -- (`&&` against a `text[]` bind) answers "Customer ID is C-23".
            COALESCE(
                agg.customer_numbers,
                CASE WHEN ic.id IS NOT NULL THEN ARRAY[ic.customer_number::text] END,
                ARRAY[]::text[]
            ) AS customer_numbers,
            ARRAY(SELECT DISTINCT unnest(COALESCE(agg.material_names, ARRAY[]::text[]) || COALESCE(items.material_names, ARRAY[]::text[]))) AS material_names,
            -- For the search box only: the invoice's own garments, and on a
            -- repair invoice the garments brought back on it, so `ORD-7`
            -- finds both the sale and every repair of that garment.
            COALESCE(agg.order_numbers, ARRAY[]::bigint[]) || ARRAY(
                SELECT ro.order_number
                FROM order_repairs r
                JOIN orders ro ON ro.id = r.order_id
                WHERE r.invoice_id = i.id
            ) AS order_numbers
        FROM invoices i
        LEFT JOIN branch recv ON recv.id = i.branch_id
        JOIN invoice_readiness ready ON ready.invoice_id = i.id
        JOIN invoice_voucher_accounting voucher ON voucher.invoice_id = i.id
        LEFT JOIN LATERAL (
            SELECT
                count(*) AS item_count,
                count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM order_cancellations x WHERE x.order_id = o.id)) AS collectible_order_count,
                count(*) FILTER (WHERE o.status = 'collected') AS collected_order_count,
                json_agg(DISTINCT jsonb_build_object(
                    'customerId', c.id,
                    'customerNumber', c.customer_number,
                    'name', c.name,
                    'mobileNo', c.mobile_no
                )) AS customers,
                string_agg(DISTINCT c.name, ', ') AS customer_names,
                string_agg(DISTINCT c.mobile_no, ', ') AS customer_mobiles,
                array_agg(DISTINCT c.customer_number::text) AS customer_numbers,
                array_agg(o.order_number) AS order_numbers,
                array_agg(DISTINCT CASE WHEN o.material_source = 'customer' THEN 'Customer material' ELSE COALESCE(mat.name, 'Unknown material') END) AS material_names,
                json_agg(DISTINCT prod.name) FILTER (WHERE prod.name IS NOT NULL) AS production_locations,
                array_agg(DISTINCT prod.name) FILTER (WHERE prod.name IS NOT NULL) AS production_location_names,
                MAX(o.collected_at) AS last_collected_at
            FROM orders o
            JOIN measurements m ON m.id = o.measurement_id
            JOIN customers c ON c.id = m.customer_id
            LEFT JOIN materials mat ON mat.id = o.material_id
            LEFT JOIN branch prod ON prod.id = o.production_branch_id
            WHERE o.invoice_id = i.id
        ) agg ON true
        -- Material, product, gift card and repair lines live in their own table.
        LEFT JOIN LATERAL (
            SELECT count(*) AS item_count,
                array_agg(DISTINCT ii.description) FILTER (WHERE ii.kind = 'material') AS material_names
            FROM invoice_items ii
            WHERE ii.invoice_id = i.id
        ) items ON true
        -- Falls back to the invoice's own customer when there are no orders to
        -- derive one from, which is the case for a pure retail sale.
        LEFT JOIN customers ic ON ic.id = i.customer_id
        -- The money state, derived from the ledger like in
        -- fetch_invoice_detail above: the paid sum, the status, and the most
        -- recent payment's method.
        LEFT JOIN invoice_balances balance ON balance.invoice_id = i.id
        LEFT JOIN LATERAL (
            SELECT payment_type
            FROM invoice_payments
            WHERE invoice_id = i.id
            ORDER BY paid_at DESC, id DESC
            LIMIT 1
        ) method ON true
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("kind", ColumnDef::new("kind", ColumnKind::Text)),
        ("search", ColumnDef::search(&SEARCH)),
        (
            "invoiceNumber",
            ColumnDef::new("invoice_number", ColumnKind::Number),
        ),
        ("date", ColumnDef::new("invoice_date", ColumnKind::Date)),
        (
            "salesAmount",
            ColumnDef::new("sales_amount", ColumnKind::Number),
        ),
        (
            "collectionMethod",
            ColumnDef::new("collection_method", ColumnKind::Text),
        ),
        (
            "targetDate",
            ColumnDef::new("target_date", ColumnKind::Date),
        ),
        (
            "customerName",
            ColumnDef::new("customer_names", ColumnKind::Text),
        ),
        (
            "customerMobile",
            ColumnDef::new("customer_mobiles", ColumnKind::Text),
        ),
        (
            "customerNumber",
            ColumnDef::new("customer_numbers", ColumnKind::TextArray),
        ),
        (
            "materials",
            ColumnDef::new("material_names", ColumnKind::TextArray),
        ),
        (
            "itemCount",
            ColumnDef::new("item_count", ColumnKind::Number),
        ),
        (
            "totalPrice",
            ColumnDef::new("total_price", ColumnKind::Number),
        ),
        (
            "amountPaid",
            ColumnDef::new("amount_paid", ColumnKind::Number),
        ),
        (
            "amountRefunded",
            ColumnDef::new("amount_refunded", ColumnKind::Number),
        ),
        (
            "paymentStatus",
            ColumnDef::new("payment_status", ColumnKind::Text),
        ),
        (
            "paymentMethod",
            ColumnDef::new("payment_method", ColumnKind::Text),
        ),
        ("collected", ColumnDef::new("collected", ColumnKind::Bool)),
        (
            "readinessStatus",
            ColumnDef::new("readiness_status", ColumnKind::Text),
        ),
        (
            "lastCollectedAt",
            ColumnDef::new("last_collected_at", ColumnKind::Date),
        ),
        (
            "receivingLocation",
            ColumnDef::new("receiving_location", ColumnKind::Text),
        ),
        (
            "productionLocations",
            ColumnDef::new("production_location_names", ColumnKind::TextArray),
        ),
    ],
    default_order: "id DESC",
};

pub async fn list_invoices(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<InvoiceListItem>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn insert_invoice(
    tx: &mut sqlx::PgTransaction<'_>,
    input: &CreateInvoiceInput,
    total_price: f64,
    gift_card_redeemed: f64,
    urgent_charge: f64,
    actor: &str,
    vat_rate: f64,
    taxable_amount: f64,
    vat_amount: f64,
) -> Result<(Uuid, chrono::DateTime<chrono::Utc>), sqlx::Error> {
    // invoice_date is server-set (DEFAULT now()) and never taken from
    // input — staff promise a target_date instead. Returned so gift card
    // expiry is checked against the actual creation date.
    let created = insert_invoice_header(
        tx,
        &InvoiceHeader {
            kind: "sale",
            target_date: input.target_date,
            branch_id: input.branch_id,
            discount: input.discount,
            discount_unit: input.discount_unit.as_str(),
            total_price,
            customer_id: input.customer_id,
            gift_card_redeemed,
            urgent_charge,
            collection_method: input.collection_method.as_str(),
            actor,
            vat_rate,
            taxable_amount,
            vat_amount,
            issuing_branch_id: input.issuing_branch_id,
            delivery_charge: input.delivery_charge,
        },
    )
    .await?;
    Ok((created.id, created.invoice_date))
}

/// Everything a new `invoices` row is written with, so the sale and repair
/// paths share one INSERT without a positional argument list.
pub struct InvoiceHeader<'a> {
    pub kind: &'a str,
    pub target_date: Option<chrono::NaiveDate>,
    pub branch_id: Option<Uuid>,
    pub discount: f64,
    pub discount_unit: &'a str,
    pub total_price: f64,
    pub customer_id: Option<Uuid>,
    pub gift_card_redeemed: f64,
    pub urgent_charge: f64,
    pub collection_method: &'a str,
    pub actor: &'a str,
    pub vat_rate: f64,
    pub taxable_amount: f64,
    pub vat_amount: f64,
    pub issuing_branch_id: Option<Uuid>,
    pub delivery_charge: f64,
}

pub struct CreatedInvoice {
    pub id: Uuid,
    pub invoice_number: i64,
    pub invoice_date: chrono::DateTime<chrono::Utc>,
}

pub async fn insert_invoice_header(
    tx: &mut sqlx::PgTransaction<'_>,
    header: &InvoiceHeader<'_>,
) -> Result<CreatedInvoice, sqlx::Error> {
    sqlx::query_as!(
        CreatedInvoice,
        r#"
        INSERT INTO invoices (
            kind,
            target_date, branch_id, discount, discount_unit,
            total_price, customer_id, gift_card_redeemed,
            urgent_charge, collection_method, created_by, vat_rate, taxable_amount, vat_amount,
            issuing_branch_id, issuing_branch_name, delivery_charge
        )
        VALUES (
            $1,
            $2, $3, $4::float8, $5, $6::float8, $7, $8::float8,
            $9::float8, $10, $11, $12::float8, $13::float8, $14::float8,
            $15, (SELECT name FROM branch WHERE id = $15), $16::float8
        )
        RETURNING id, invoice_number AS "invoice_number!", invoice_date
        "#,
        header.kind,
        header.target_date,
        header.branch_id,
        header.discount,
        header.discount_unit,
        header.total_price,
        header.customer_id,
        header.gift_card_redeemed,
        header.urgent_charge,
        header.collection_method,
        header.actor,
        header.vat_rate,
        header.taxable_amount,
        header.vat_amount,
        header.issuing_branch_id,
        header.delivery_charge,
    )
    .fetch_one(&mut **tx)
    .await
}

/// Locks the invoice before reading its ledger in a separate statement.
/// That later read observes any changes committed while lock acquisition
/// waited. `None` means the invoice does not exist.
pub struct LockedInvoice {
    pub kind: String,
    pub delivery_charge: f64,
    pub collection_method: String,
    pub vat_rate: f64,
    pub total_price: f64,
    /// The server-set creation date. Gift card expiry on an edit is checked
    /// against this — the date the sale happened — not the editable target.
    pub invoice_date: chrono::DateTime<chrono::Utc>,
}

pub async fn lock_invoice(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Option<LockedInvoice>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT kind AS "kind!", invoice_date, vat_rate::float8 AS "vat_rate!", delivery_charge::float8 AS "delivery_charge!", collection_method,
               total_price::float8 AS "total_price!"
        FROM invoices
        WHERE id = $1
        FOR UPDATE
        "#,
        invoice_id,
    )
    .fetch_optional(&mut **tx)
    .await?;

    Ok(row.map(|row| LockedInvoice {
        kind: row.kind,
        delivery_charge: row.delivery_charge,
        collection_method: row.collection_method,
        vat_rate: row.vat_rate,
        total_price: row.total_price,
        invoice_date: row.invoice_date,
    }))
}

/// What the ledger holds for this invoice so far. Read inside the same
/// transaction (and after the lock above) so the caller validates against a
/// sum no concurrent payment can move.
pub async fn sum_payments(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<f64, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        r#"
        SELECT COALESCE(SUM(amount), 0)::float8 AS "paid!"
        FROM invoice_payments
        WHERE invoice_id = $1
        "#,
        invoice_id,
    )
    .fetch_one(&mut **tx)
    .await?)
}

/// Records one payment. Callers validate the amount against the remaining
/// balance first — see service::validate_payment_amount.
pub async fn insert_payment(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    order_id: Option<Uuid>,
    amount: f64,
    payment_type: Option<&str>,
    branch_id: Option<Uuid>,
    actor: &str,
) -> Result<InvoicePayment, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        INSERT INTO invoice_payments (invoice_id, order_id, amount, payment_type, recorded_by, branch_id)
        VALUES ($1, $2, $3::float8, $4, $5, $6)
        RETURNING id, amount::float8 AS "amount!", payment_type, paid_at, order_id, recorded_by,
               branch_id, (SELECT b.name FROM branch b WHERE b.id = invoice_payments.branch_id) AS "branch_name?"
        "#,
        invoice_id,
        order_id,
        amount,
        payment_type,
        actor,
        branch_id,
    )
    .fetch_one(&mut **tx)
    .await?;

    Ok(InvoicePayment {
        id: row.id,
        amount: row.amount,
        payment_type: row.payment_type,
        paid_at: row.paid_at,
        order_id: row.order_id,
        recorded_by: row.recorded_by,
        branch_id: row.branch_id,
        branch_name: row.branch_name,
    })
}

/// Read only after acquiring the parent invoice lock.
pub async fn previous_payment_request(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    request_id: Uuid,
) -> Result<Option<(InvoicePayment, Vec<u8>)>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT id, amount::float8 AS "amount!", payment_type, paid_at, order_id, recorded_by,
               branch_id, (SELECT b.name FROM branch b WHERE b.id = invoice_payments.branch_id) AS "branch_name?",
               request_hash AS "request_hash!"
        FROM invoice_payments WHERE invoice_id = $1 AND request_id = $2
        "#,
        invoice_id,
        request_id,
    )
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row.map(|row| {
        (
            InvoicePayment {
                id: row.id,
                amount: row.amount,
                payment_type: row.payment_type,
                paid_at: row.paid_at,
                order_id: row.order_id,
                recorded_by: row.recorded_by,
                branch_id: row.branch_id,
                branch_name: row.branch_name,
            },
            row.request_hash,
        )
    }))
}

pub async fn insert_requested_payment(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    input: &RecordPaymentInput,
    branch_id: Option<Uuid>,
    hash: &[u8],
    actor: &str,
) -> Result<InvoicePayment, sqlx::Error> {
    sqlx::query_as!(
        InvoicePayment,
        r#"
        INSERT INTO invoice_payments (invoice_id, order_id, amount, payment_type, request_id, request_hash, recorded_by, branch_id)
        VALUES ($1, $2, $3::float8, $4, $5, $6, $7, $8)
        RETURNING id, amount::float8 AS "amount!", payment_type, paid_at, order_id, recorded_by,
               branch_id, (SELECT b.name FROM branch b WHERE b.id = invoice_payments.branch_id) AS "branch_name?"
        "#,
        invoice_id,
        input.order_id,
        input.amount,
        input.payment_type.as_str(),
        input.request_id,
        hash,
        actor,
        branch_id,
    )
    .fetch_one(&mut **tx)
    .await
}

/// One payment of this invoice, locked for a correction. Also returns the
/// payment's idempotency key, which a removal keeps in the audit trail.
pub async fn lock_payment(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    payment_id: Uuid,
) -> Result<Option<(InvoicePayment, Option<Uuid>)>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT id, amount::float8 AS "amount!", payment_type, paid_at, order_id, recorded_by,
               branch_id, (SELECT b.name FROM branch b WHERE b.id = invoice_payments.branch_id) AS "branch_name?",
               request_id
        FROM invoice_payments
        WHERE id = $1 AND invoice_id = $2
        FOR UPDATE
        "#,
        payment_id,
        invoice_id,
    )
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row.map(|row| {
        (
            InvoicePayment {
                id: row.id,
                amount: row.amount,
                payment_type: row.payment_type,
                paid_at: row.paid_at,
                order_id: row.order_id,
                recorded_by: row.recorded_by,
                branch_id: row.branch_id,
                branch_name: row.branch_name,
            },
            row.request_id,
        )
    }))
}

/// Rewrites a payment's amount, method and branch in place. `paid_at`, the pickup it
/// was attributed to and who took it are kept: a correction fixes what was
/// entered, not when or by whom the money was taken.
pub async fn update_payment(
    tx: &mut sqlx::PgTransaction<'_>,
    payment_id: Uuid,
    amount: f64,
    payment_type: Option<&str>,
    branch_id: Option<Uuid>,
) -> Result<InvoicePayment, sqlx::Error> {
    sqlx::query_as!(
        InvoicePayment,
        r#"
        UPDATE invoice_payments
        SET amount = $2::float8, payment_type = $3, branch_id = $4
        WHERE id = $1
        RETURNING id, amount::float8 AS "amount!", payment_type, paid_at, order_id, recorded_by,
               branch_id, (SELECT b.name FROM branch b WHERE b.id = invoice_payments.branch_id) AS "branch_name?"
        "#,
        payment_id,
        amount,
        payment_type,
        branch_id,
    )
    .fetch_one(&mut **tx)
    .await
}

pub async fn delete_payment(
    tx: &mut sqlx::PgTransaction<'_>,
    payment_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM invoice_payments WHERE id = $1", payment_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_payment_correction(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    before: &InvoicePayment,
    after: Option<&InvoicePayment>,
    request_id: Option<Uuid>,
    reason: &str,
    actor: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO invoice_payment_corrections (
            invoice_id, payment_id, action, amount_before, amount_after,
            payment_type_before, payment_type_after, request_id, reason, actor,
            paid_at, order_id, recorded_by, branch_id_before, branch_id_after, occurred_at
        )
        -- clock_timestamp(), not the default now(): now() is when the
        -- transaction began, before it waited for the invoice lock, so a
        -- correction that queued behind another would be dated before it.
        VALUES ($1, $2, $3, $4::float8, $5::float8, $6, $7, $8, $9, $10, $11, $12, $13,
                $14, $15, clock_timestamp())
        "#,
        invoice_id,
        before.id,
        if after.is_some() { "edited" } else { "removed" },
        before.amount,
        after.map(|payment| payment.amount),
        before.payment_type.as_deref(),
        after.and_then(|payment| payment.payment_type.as_deref()),
        request_id,
        reason,
        actor,
        before.paid_at,
        before.order_id,
        before.recorded_by.as_deref(),
        before.branch_id,
        after.and_then(|payment| payment.branch_id),
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// True when the payment a request recorded was later removed by a manager:
/// a late retry of that request must not record it again.
pub async fn payment_request_was_removed(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    request_id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT EXISTS(
            SELECT 1 FROM invoice_payment_corrections
            WHERE invoice_id = $1 AND request_id = $2 AND action = 'removed'
        ) AS "exists!"
        "#,
        invoice_id,
        request_id,
    )
    .fetch_one(&mut **tx)
    .await
}

pub async fn list_payment_corrections(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<PaymentCorrectionRecord>, sqlx::Error> {
    sqlx::query_as!(
        PaymentCorrectionRecord,
        r#"
        SELECT id, payment_id, action,
               amount_before::float8 AS "amount_before!",
               amount_after::float8 AS "amount_after?",
               payment_type_before, payment_type_after,
               (SELECT name FROM branch WHERE id = branch_id_before) AS "branch_before?",
               (SELECT name FROM branch WHERE id = branch_id_after) AS "branch_after?",
               reason, actor, occurred_at,
               paid_at, order_id, recorded_by
        FROM invoice_payment_corrections
        WHERE invoice_id = $1
        ORDER BY occurred_at, id
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

/// Every payment on the invoice, oldest first — the history the detail page
/// and the printed document read.
pub async fn list_payments(
    executor: impl sqlx::PgExecutor<'_>,
    invoice_id: Uuid,
) -> Result<Vec<InvoicePayment>, sqlx::Error> {
    sqlx::query_as!(
        InvoicePayment,
        r#"
        SELECT id, amount::float8 AS "amount!", payment_type, paid_at, order_id, recorded_by,
               branch_id, (SELECT b.name FROM branch b WHERE b.id = invoice_payments.branch_id) AS "branch_name?"
        FROM invoice_payments
        WHERE invoice_id = $1
        ORDER BY paid_at, id
        "#,
        invoice_id,
    )
    .fetch_all(executor)
    .await
}

/// The most recent payment's method, for header displays. `None` when nothing
/// has been paid yet — or when the latest payment recorded no method.
pub async fn latest_payment_method(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    let method = sqlx::query_scalar!(
        r#"
        SELECT payment_type
        FROM invoice_payments
        WHERE invoice_id = $1
        ORDER BY paid_at DESC, id DESC
        LIMIT 1
        "#,
        invoice_id,
    )
    .fetch_optional(&mut **tx)
    .await?
    .flatten();

    Ok(method)
}

/// Guards the payment endpoint: a pickup payment attributed to an order of
/// another invoice must not land here.
pub async fn order_belongs_to_invoice(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
    invoice_id: Uuid,
) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        r#"
        SELECT EXISTS(
            SELECT 1 FROM orders
            WHERE id = $1 AND invoice_id = $2
        ) AS "exists!"
        "#,
        order_id,
        invoice_id,
    )
    .fetch_one(&mut **tx)
    .await?)
}

/// Marks every still-pending order on the invoice collected. Already-collected
/// rows are left alone — re-stamping their `collected_at` would rewrite when
/// they were actually collected, which matters once settlement can land after
/// collection (see service::collect_invoice). The money is settled separately
/// by the caller inserting a balancing payment.
pub async fn mark_orders_collected(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE orders
        SET status = 'collected', collected_at = now()
        WHERE invoice_id = $1 AND status <> 'collected'
          AND NOT EXISTS(SELECT 1 FROM order_cancellations c WHERE c.order_id = orders.id)
        "#,
        invoice_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn insert_order(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    measurement_id: Uuid,
    order: &CreateOrderInput,
    urgent_charge: f64,
    invoice_package_id: Option<Uuid>,
) -> Result<Uuid, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        INSERT INTO orders (
            measurement_id, material_id, material_amount, invoice_id, price,
            thobe_type, f_pocket, s_pocket, collar, sleeve, patti, emd, more_details,
            production_branch_id, material_source, customer_material_description, base_price, is_urgent, urgent_charge, material_stock_branch_id,
            invoice_package_id, design_group
        )
        VALUES ($1, $2, $3::float8, $4, $5::float8, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::float8, $18, $19::float8, $20, $21, $22)
        RETURNING id
        "#,
        measurement_id,
        order.material_id,
        order.material_amount,
        invoice_id,
        order.price,
        order.thobe_type,
        order.f_pocket,
        order.s_pocket,
        order.collar,
        order.sleeve,
        order.patti,
        order.emd,
        order.more_details,
        order.production_location_id,
        order.material_source.as_str(),
        order
            .customer_material_description
            .as_deref()
            .map(str::trim),
        order.base_price,
        order.is_urgent,
        urgent_charge,
        order.material_location_id,
        invoice_package_id,
        order.design_group,
    )
    .fetch_one(&mut **tx)
    .await?;

    Ok(row.id)
}

// `description` is stored rather than joined at read time so a line keeps the
// name the product was sold under, even if the catalog entry is renamed later.
pub async fn insert_product_item(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    line: &CreateProductLineInput,
    description: &str,
    line_total: f64,
    invoice_package_id: Option<Uuid>,
) -> Result<Uuid, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        INSERT INTO invoice_items (
            invoice_id, kind, product_id, branch_id,
            description, quantity, unit_price, line_total, invoice_package_id,
            package_family_id
        )
        VALUES ($1, 'product', $2, $3, $4, $5::float8, $6::float8, $7::float8, $8, $9)
        RETURNING id
        "#,
        invoice_id,
        line.product_id,
        line.branch_id,
        description,
        line.quantity,
        line.unit_price,
        line_total,
        invoice_package_id,
        line.package_family_id,
    )
    .fetch_one(&mut **tx)
    .await?;

    Ok(row.id)
}

pub async fn insert_gift_card_item(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    gift_card_id: Uuid,
    description: &str,
    amount: f64,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO invoice_items (
            invoice_id, kind, gift_card_id,
            description, quantity, unit_price, line_total
        )
        VALUES ($1, 'gift_card', $2, $3, 1, $4::float8, $4::float8)
        "#,
        invoice_id,
        gift_card_id,
        description,
        amount,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Adds one garment's line to a repair invoice and returns its id.
pub async fn insert_repair_item(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    description: &str,
    amount: f64,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        INSERT INTO invoice_items (
            invoice_id, kind, description, quantity, unit_price, line_total
        )
        VALUES ($1, 'repair', $2, 1, $3::float8, $3::float8)
        RETURNING id
        "#,
        invoice_id,
        description,
        amount,
    )
    .fetch_one(&mut **tx)
    .await
}

pub async fn reprice_repair_line(
    tx: &mut sqlx::PgTransaction<'_>,
    item_id: Uuid,
    description: &str,
    amount: f64,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE invoice_items
        SET description = $2, unit_price = $3::float8, line_total = $3::float8
        WHERE id = $1 AND kind = 'repair'
        "#,
        item_id,
        description,
        amount,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn repair_line_total(
    tx: &mut sqlx::PgTransaction<'_>,
    item_id: Uuid,
) -> Result<f64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT line_total::float8 AS "total!" FROM invoice_items WHERE id = $1 AND kind = 'repair'"#,
        item_id,
    )
    .fetch_one(&mut **tx)
    .await
}

/// What the repair lines on an invoice add up to, VAT included.
pub async fn repair_lines_total(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<f64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT COALESCE(SUM(line_total), 0)::float8 AS "total!"
        FROM invoice_items WHERE invoice_id = $1 AND kind = 'repair'
        "#,
        invoice_id,
    )
    .fetch_one(&mut **tx)
    .await
}

/// Writes the total and its VAT snapshot together so they cannot disagree.
pub async fn set_invoice_money(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    total: f64,
    taxable: f64,
    vat: f64,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE invoices
        SET total_price = $2::float8, taxable_amount = $3::float8, vat_amount = $4::float8
        WHERE id = $1
        "#,
        invoice_id,
        total,
        taxable,
        vat,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Credits one repair's line. `request_id` is the repair's id, so cancelling
/// twice is a unique violation instead of a second credit.
pub async fn insert_repair_cancellation(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    repair_id: Uuid,
    item_id: Uuid,
    hash: &[u8],
    amount: f64,
    actor: &str,
) -> Result<(), sqlx::Error> {
    let return_id = sqlx::query!(
        r#"
        INSERT INTO invoice_returns (invoice_id, request_id, request_hash, reason, amount, created_by, kind)
        VALUES ($1, $2, $3, 'Repair cancelled', $4::float8, $5, 'cancellation')
        RETURNING id
        "#,
        invoice_id,
        repair_id,
        hash,
        amount,
        actor,
    )
    .fetch_one(&mut **tx)
    .await?;
    // The history reads a return's lines, so the credit names what it voided.
    sqlx::query!(
        r#"
        INSERT INTO invoice_return_lines
            (return_id, item_id, description, quantity, amount, restocked)
        SELECT $1, i.id, i.description, 1, $3::float8, false
        FROM invoice_items i WHERE i.id = $2
        "#,
        return_id.id,
        item_id,
        amount,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Old tailoring lines, for restoring the material they consumed.
pub struct OldOrderLine {
    pub material_id: Option<Uuid>,
    pub material_stock_branch_id: Option<Uuid>,
    pub material_amount: f64,
}

/// Old retail lines, for restoring the product stock they consumed.
pub struct OldProductLine {
    pub product_id: Option<Uuid>,
    pub branch_id: Option<Uuid>,
    pub quantity: f64,
}

/// A gift card this invoice sold, with the row to delete if the edit drops it.
pub struct OldGiftCardSale {
    pub gift_card_id: Uuid,
    pub code: String,
}

/// Gift card tender this invoice spent, for paying the balance back.
pub struct OldRedemption {
    pub gift_card_id: Uuid,
    pub amount: f64,
}

/// A measurement row this invoice's orders point at, with the customer it was
/// taken for. The update matches these against the edited blocks to decide
/// which rows to rewrite in place.
pub struct OldMeasurementRef {
    pub measurement_id: Uuid,
    pub customer_id: Uuid,
}

/// Load editable lines with their original references, stock hints, and card tax provenance.
pub async fn fetch_invoice_edit(
    state: &AppState,
    invoice_id: Uuid,
) -> Result<Option<InvoiceEdit>, sqlx::Error> {
    let mut conn = state.db().acquire().await?;
    fetch_invoice_edit_conn(&mut conn, invoice_id).await
}

/// The same read inside an open transaction, so an edit can capture the state
/// it is about to tear down without seeing another writer's changes.
pub(crate) async fn fetch_invoice_edit_conn(
    conn: &mut sqlx::PgConnection,
    invoice_id: Uuid,
) -> Result<Option<InvoiceEdit>, sqlx::Error> {
    let Some(header) = sqlx::query!(
        r#"
        SELECT
            i.invoice_number,
            i.vat_rate::float8 AS "vat_rate!",
            i.invoice_date,
            i.target_date,
            i.urgent_charge::float8 AS "urgent_charge!",
            i.delivery_charge::float8 AS "delivery_charge!",
            i.collection_method,
            i.branch_id,
            i.issuing_branch_id,
            i.issuing_branch_name,
            b.name AS "branch_name?",
            i.discount::float8 AS "discount!",
            i.discount_unit,
            i.customer_id,
            buyer.name AS "buyer_name?"
        FROM invoices i
        LEFT JOIN branch b ON b.id = i.branch_id
        LEFT JOIN customers buyer ON buyer.id = i.customer_id
        WHERE i.id = $1
        "#,
        invoice_id,
    )
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };

    // One row per order, carrying its block's customer and measurement along:
    // blocks are rebuilt app-side by grouping on (customer, measurement).
    let order_rows = sqlx::query!(
        r#"
        SELECT
            o.id AS original_order_id,
            o.invoice_package_id,
            m.customer_id,
            c.customer_number,
            c.name AS customer_name,
            c.mobile_no AS customer_mobile_no,
            c.address AS customer_address,
            m.id AS measurement_id,
            m.measurement_date,
            m.type,
            m.fit,
            m.front_height::float8 AS front_height,
            m.back_height::float8 AS back_height,
            m.chest::float8 AS chest,
            m.waist::float8 AS waist,
            m.hip::float8 AS hip,
            m.shoulder::float8 AS shoulder,
            m.shoulder_down::float8 AS shoulder_down,
            m.sleeve_length,
            m.neck_size::float8 AS neck_size,
            m.open_hand::float8 AS open_hand,
            m.chest_up::float8 AS chest_up,
            m.cuff_width::float8 AS cuff_width,
            m.cuff_size::float8 AS cuff_size,
            m.neck_width::float8 AS neck_width,
            m.armhole,
            m.fo_width::float8 AS fo_width,
            m.fo::float8 AS fo,
            m.bottom,
            m.bottom_fold::float8 AS bottom_fold,
            m.full_body::float8 AS full_body,
            m.sleeve_half,
            m.open_fold::float8 AS open_fold,
            m.front_pocket_length::float8 AS front_pocket_length,
            m.front_pocket_length_by_width,
            m.side_pocket::float8 AS side_pocket,
            m.side_pocket_length_by_width,
            m.mobile_pocket_length_by_width,
            o.material_id,
            o.material_source,
            o.customer_material_description,
            COALESCE(mat.name, o.customer_material_description, 'Unknown material') AS "material_name!",
            COALESCE(mat.unit, 'meters') AS "material_unit!",
            o.material_amount::float8 AS "material_amount!",
            o.production_branch_id,
            o.material_stock_branch_id AS material_location_id,
            stock_branch.name AS "material_location_name?",
            b.name AS "production_location_name?",
            ms.quantity::float8 AS stock_quantity,
            o.price::float8 AS "price!",
            o.base_price::float8 AS "base_price!",
            o.is_urgent,
            o.urgent_charge::float8 AS "urgent_charge!",
            o.thobe_type,
            o.f_pocket,
            o.s_pocket,
            o.collar,
            o.sleeve,
            o.patti,
            o.emd,
            o.more_details,
            o.design_group
        FROM orders o
        JOIN measurements m ON m.id = o.measurement_id
        JOIN customers c ON c.id = m.customer_id
        LEFT JOIN materials mat ON mat.id = o.material_id
        LEFT JOIN branch b ON b.id = o.production_branch_id
        LEFT JOIN branch stock_branch ON stock_branch.id = o.material_stock_branch_id
        LEFT JOIN material_stock ms
            ON ms.material_id = o.material_id
            AND ms.branch_id = o.material_stock_branch_id
        WHERE o.invoice_id = $1
        ORDER BY o.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *conn)
    .await?;

    // Grouped by (customer, measurement) the way the form's customer blocks
    // were entered: one measurement snapshot per block.
    let mut customers: Vec<InvoiceEditCustomer> = Vec::new();
    for row in order_rows {
        let measurement = CreateMeasurementInput {
            date: row.measurement_date,
            r#type: row.r#type,
            fit: row.fit,
            front_height: row.front_height,
            back_height: row.back_height,
            chest: row.chest,
            waist: row.waist,
            hip: row.hip,
            shoulder: row.shoulder,
            shoulder_down: row.shoulder_down,
            sleeve_length: row.sleeve_length,
            neck_size: row.neck_size,
            open_hand: row.open_hand,
            chest_up: row.chest_up,
            cuff_width: row.cuff_width,
            cuff_size: row.cuff_size,
            neck_width: row.neck_width,
            armhole: row.armhole,
            fo_width: row.fo_width,
            fo: row.fo,
            bottom: row.bottom,
            bottom_fold: row.bottom_fold,
            full_body: row.full_body,
            sleeve_half: row.sleeve_half,
            open_fold: row.open_fold,
            front_pocket_length: row.front_pocket_length,
            front_pocket_length_by_width: row.front_pocket_length_by_width,
            side_pocket: row.side_pocket,
            side_pocket_length_by_width: row.side_pocket_length_by_width,
            mobile_pocket_length_by_width: row.mobile_pocket_length_by_width,
        };
        let order = InvoiceEditOrder {
            original_order_id: row.original_order_id,
            package_key: row.invoice_package_id,
            base_price: row.base_price,
            material_id: row.material_id,
            material_source: row.material_source.clone(),
            customer_material_description: row.customer_material_description,
            material_name: row.material_name,
            material_unit: row.material_unit,
            material_amount: row.material_amount,
            production_location_id: row.production_branch_id,
            production_location_name: row.production_location_name,
            material_location_id: if row.material_source == "shop" {
                row.material_location_id
            } else {
                None
            },
            material_location_name: if row.material_source == "shop" {
                row.material_location_name
            } else {
                None
            },
            stock_quantity: row.stock_quantity,
            price: row.price,
            is_urgent: row.is_urgent,
            urgent_charge: row.urgent_charge,
            thobe_type: row.thobe_type,
            f_pocket: row.f_pocket,
            s_pocket: row.s_pocket,
            collar: row.collar,
            sleeve: row.sleeve,
            patti: row.patti,
            emd: row.emd,
            more_details: row.more_details,
            design_group: row.design_group,
        };

        match customers.iter_mut().find(|block| {
            block.existing_customer_id == row.customer_id
                && block.measurement_id == Some(row.measurement_id)
        }) {
            Some(block) => block.orders.push(order),
            None => customers.push(InvoiceEditCustomer {
                existing_customer_id: row.customer_id,
                customer_number: row.customer_number,
                customer_name: row.customer_name,
                customer_mobile_no: row.customer_mobile_no,
                customer_address: row.customer_address,
                measurement_id: Some(row.measurement_id),
                measurement,
                orders: vec![order],
            }),
        }
    }

    let product_rows = sqlx::query!(
        r#"
        SELECT
            ii.id AS original_item_id,
            ii.product_id,
            ii.description,
            ii.quantity::float8 AS "quantity!",
            ii.unit_price::float8 AS "unit_price!",
            ii.branch_id,
            b.name AS "branch_name?",
            ps.quantity::float8 AS stock_quantity
        FROM invoice_items ii
        LEFT JOIN branch b ON b.id = ii.branch_id
        LEFT JOIN product_stock ps
            ON ps.product_id = ii.product_id
            AND ps.branch_id = ii.branch_id
        WHERE invoice_id = $1 AND kind = 'product' AND invoice_package_id IS NULL
        ORDER BY ii.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *conn)
    .await?;

    let gift_rows = sqlx::query!(
        r#"
        SELECT g.code, ii.line_total::float8 AS "amount!", g.expires_on, g.bought_for, g.recipient_phone
        FROM invoice_items ii
        JOIN gift_cards g ON g.id = ii.gift_card_id
        WHERE ii.invoice_id = $1 AND ii.kind = 'gift_card'
        ORDER BY ii.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *conn)
    .await?;

    let redemption_rows = sqlx::query!(
        r#"
        SELECT g.code, r.amount::float8 AS "amount!",
               EXISTS(SELECT 1 FROM invoice_items WHERE gift_card_id=gift_card_original_id(g.id) AND kind='gift_card') AS "taxed_at_issue!"
        FROM gift_card_redemptions r
        JOIN gift_cards g ON g.id = r.gift_card_id
        WHERE r.invoice_id = $1
        ORDER BY r.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *conn)
    .await?;

    // The ledger is untouched by edits; it rides along so the form can map an
    // untouched ledger back to its payments input.
    let payments = sqlx::query_as!(
        InvoicePayment,
        r#"
        SELECT id, amount::float8 AS "amount!", payment_type, paid_at, order_id, recorded_by,
               branch_id, (SELECT b.name FROM branch b WHERE b.id = invoice_payments.branch_id) AS "branch_name?"
        FROM invoice_payments
        WHERE invoice_id = $1
        ORDER BY paid_at, id
        "#,
        invoice_id,
    )
    .fetch_all(&mut *conn)
    .await?;

    Ok(Some(InvoiceEdit {
        issuing_branch_id: header.issuing_branch_id,
        issuing_branch_name: header.issuing_branch_name,
        vat_rate: header.vat_rate,
        id: invoice_id,
        invoice_number: header.invoice_number,
        date: header.invoice_date,
        target_date: header.target_date,
        urgent_charge: header.urgent_charge,
        delivery_charge: header.delivery_charge,
        collection_method: header.collection_method,
        branch_id: header.branch_id,
        branch_name: header.branch_name,
        discount: header.discount,
        discount_unit: header.discount_unit,
        payments,
        customer_id: header.customer_id,
        buyer_name: header.buyer_name,
        customers,
        packages: edit_packages(&mut *conn, invoice_id).await?,
        materials: material_lines(&mut *conn, invoice_id).await?,
        products: product_rows
            .into_iter()
            .map(|row| InvoiceEditProductLine {
                original_item_id: row.original_item_id,
                product_id: row.product_id,
                product_name: row.description,
                quantity: row.quantity,
                unit_price: row.unit_price,
                branch_id: row.branch_id,
                branch_name: row.branch_name,
                stock_quantity: row.stock_quantity,
            })
            .collect(),
        gift_cards: gift_rows
            .into_iter()
            .map(|row| InvoiceEditGiftCardLine {
                code: row.code,
                amount: row.amount,
                bought_for: row.bought_for,
                recipient_phone: row.recipient_phone,
                expires_on: row.expires_on,
            })
            .collect(),
        gift_card_redemptions: redemption_rows
            .into_iter()
            .map(|row| InvoiceEditRedemption {
                code: row.code,
                amount: row.amount,
                taxed_at_issue: row.taxed_at_issue,
            })
            .collect(),
    }))
}

/// True once any order on the invoice has been collected.
pub async fn invoice_has_collected_orders(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        r#"
        SELECT EXISTS(
            SELECT 1 FROM orders
            WHERE invoice_id = $1 AND status = 'collected'
        ) AS "exists!"
        "#,
        invoice_id,
    )
    .fetch_one(&mut **tx)
    .await?)
}

pub async fn old_order_lines(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<OldOrderLine>, sqlx::Error> {
    sqlx::query_as!(
        OldOrderLine,
        r#"
        SELECT material_id, material_stock_branch_id, material_amount::float8 AS "material_amount!"
        FROM orders
        WHERE invoice_id = $1
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub async fn old_product_lines(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<OldProductLine>, sqlx::Error> {
    sqlx::query_as!(
        OldProductLine,
        r#"
        SELECT product_id, branch_id, quantity::float8 AS "quantity!"
        FROM invoice_items
        WHERE invoice_id = $1 AND kind = 'product'
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub async fn old_gift_card_sales(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<OldGiftCardSale>, sqlx::Error> {
    sqlx::query_as!(
        OldGiftCardSale,
        r#"
        SELECT g.id AS gift_card_id, g.code
        FROM invoice_items ii
        JOIN gift_cards g ON g.id = ii.gift_card_id
        WHERE ii.invoice_id = $1 AND ii.kind = 'gift_card'
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub async fn old_redemptions(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<OldRedemption>, sqlx::Error> {
    sqlx::query_as!(
        OldRedemption,
        r#"
        SELECT gift_card_id, amount::float8 AS "amount!"
        FROM gift_card_redemptions
        WHERE invoice_id = $1
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub async fn old_measurement_refs(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<OldMeasurementRef>, sqlx::Error> {
    sqlx::query_as!(
        OldMeasurementRef,
        r#"
        SELECT DISTINCT o.measurement_id, m.customer_id
        FROM orders o
        JOIN measurements m ON m.id = o.measurement_id
        WHERE o.invoice_id = $1
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

/// True once a sold card has been spent or replaced, making its original sale immutable.
/// Its history and replacement links must survive rather than being rebuilt by an edit.
pub async fn sold_card_was_used(
    tx: &mut sqlx::PgTransaction<'_>,
    gift_card_id: Uuid,
) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        r#"
        SELECT EXISTS(
            SELECT 1 FROM gift_card_redemptions
            WHERE gift_card_id = $1
        ) OR EXISTS(SELECT 1 FROM gift_cards WHERE replaces_card_id=$1) AS "exists!"
        "#,
        gift_card_id,
    )
    .fetch_one(&mut **tx)
    .await?)
}

/// Locks the gift cards an edit is about to reverse, so a till redemption
/// can't land between the spent-check and the delete.
pub async fn lock_gift_cards(
    tx: &mut sqlx::PgTransaction<'_>,
    gift_card_ids: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        SELECT id FROM gift_cards
        WHERE id = ANY($1)
        FOR UPDATE
        "#,
        gift_card_ids,
    )
    .fetch_all(&mut **tx)
    .await?;

    Ok(())
}

// Restores are plain additions: the row must exist, since the guarded
// decrement that consumed it required one.
pub async fn restore_material_stock(
    tx: &mut sqlx::PgTransaction<'_>,
    material_id: Uuid,
    branch_id: Uuid,
    amount: f64,
    context: &crate::stock_ledger::StockContext,
) -> Result<(), sqlx::Error> {
    crate::stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        UPDATE material_stock
        SET quantity = quantity + $3::float8
        WHERE material_id = $1 AND branch_id = $2
        "#,
        material_id,
        branch_id,
        amount,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn restore_product_stock(
    tx: &mut sqlx::PgTransaction<'_>,
    product_id: Uuid,
    branch_id: Uuid,
    quantity: f64,
    context: &crate::stock_ledger::StockContext,
) -> Result<(), sqlx::Error> {
    crate::stock_ledger::attribute(tx, context).await?;
    sqlx::query!(
        r#"
        UPDATE product_stock
        SET quantity = quantity + $3::float8
        WHERE product_id = $1 AND branch_id = $2
        "#,
        product_id,
        branch_id,
        quantity,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Restore tender to the latest card in its replacement chain without reviving old codes.
pub async fn refund_gift_card(
    tx: &mut sqlx::PgTransaction<'_>,
    gift_card_id: Uuid,
    amount: f64,
) -> Result<(), sqlx::Error> {
    let current =
        crate::features::gift_cards::repository::lock_current_card(tx, gift_card_id).await?;
    sqlx::query!(
        r#"
        UPDATE gift_cards
        SET balance = balance + $2::float8
        WHERE id = $1
        "#,
        current.id,
        amount,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn delete_redemptions(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"DELETE FROM gift_card_redemptions WHERE invoice_id = $1"#,
        invoice_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn delete_orders(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(r#"DELETE FROM orders WHERE invoice_id = $1"#, invoice_id,)
        .execute(&mut **tx)
        .await?;

    Ok(())
}

pub async fn delete_items(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"DELETE FROM invoice_items WHERE invoice_id = $1"#,
        invoice_id,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// A product line that has been in for repair, as the edit found it. Repairs
/// keep their own invoice and record, so an edit only has to point them at
/// the rebuilt line.
pub struct RepairedProductLine {
    pub item_id: Uuid,
    pub product_id: Uuid,
    pub invoice_package_id: Option<Uuid>,
    pub branch_id: Option<Uuid>,
    pub description: String,
}

pub async fn repaired_product_lines(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<RepairedProductLine>, sqlx::Error> {
    sqlx::query_as!(
        RepairedProductLine,
        r#"
        SELECT ii.id AS item_id, ii.product_id AS "product_id!", ii.invoice_package_id,
               ii.branch_id, ii.description
        FROM invoice_items ii
        WHERE ii.invoice_id = $1
            AND EXISTS (SELECT 1 FROM order_repairs r WHERE r.product_item_id = ii.id)
        ORDER BY ii.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

/// The rebuilt lines of a kept package holding a repaired line's product. Two
/// of them differ only in where the pieces came from, so the line from the same
/// location comes first and the others can take what it has no room for.
pub async fn package_product_lines(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_package_id: Uuid,
    line: &RepairedProductLine,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT id FROM invoice_items
        WHERE invoice_package_id = $1 AND product_id = $2
        ORDER BY (branch_id IS NOT DISTINCT FROM $3) DESC, quantity DESC, id
        "#,
        invoice_package_id,
        line.product_id,
        line.branch_id,
    )
    .fetch_all(&mut **tx)
    .await
}

/// Moves a line's repairs onto its rebuilt lines, each to the first in
/// `new_item_ids` with room for it: a piece in repair takes one whole piece of
/// the line, a finished or cancelled repair takes none. False when one fits
/// nowhere, because the line was removed, swapped for another product or cut
/// below its pieces in repair.
pub async fn carry_product_repairs(
    tx: &mut sqlx::PgTransaction<'_>,
    line: &RepairedProductLine,
    new_item_ids: &[Uuid],
) -> Result<bool, sqlx::Error> {
    let repairs = sqlx::query_scalar!(
        r#"SELECT id FROM order_repairs WHERE product_item_id = $1 ORDER BY id"#,
        line.item_id,
    )
    .fetch_all(&mut **tx)
    .await?;
    for repair_id in repairs {
        let moved = sqlx::query!(
            r#"
            UPDATE order_repairs r SET product_item_id = target.id
            FROM invoice_items target
            WHERE r.id = $1 AND target.id = (
                SELECT ii.id FROM invoice_items ii
                WHERE ii.id = ANY($2) AND ii.product_id = $3
                    AND (
                        r.status NOT IN ('open', 'in_progress', 'completed')
                        OR ii.quantity >= 1 + (
                            SELECT count(*) FROM order_repairs other
                            WHERE other.product_item_id = ii.id
                                AND other.status IN ('open', 'in_progress', 'completed')
                        )
                    )
                ORDER BY array_position($2, ii.id) LIMIT 1
            )
            "#,
            repair_id,
            new_item_ids,
            line.product_id,
        )
        .execute(&mut **tx)
        .await?;
        if moved.rows_affected() == 0 {
            return Ok(false);
        }
    }
    Ok(true)
}

pub async fn delete_gift_cards(
    tx: &mut sqlx::PgTransaction<'_>,
    gift_card_ids: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"DELETE FROM gift_cards WHERE id = ANY($1)"#,
        gift_card_ids,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn update_invoice_header(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    input: &CreateInvoiceInput,
    total_price: f64,
    gift_card_redeemed: f64,
    urgent_charge: f64,
    taxable_amount: f64,
    vat_amount: f64,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE invoices
        SET target_date = $2,
            branch_id = $3,
            discount = $4::float8,
            discount_unit = $5,
            customer_id = $6,
            total_price = $7::float8,
            gift_card_redeemed = $8::float8,
            urgent_charge = $9::float8,
            collection_method = $10,
            taxable_amount = $11::float8,
            vat_amount = $12::float8,
            delivery_charge = $14::float8,
            issuing_branch_id = $13,
            issuing_branch_name = CASE WHEN issuing_branch_id IS NOT DISTINCT FROM $13
                THEN issuing_branch_name ELSE (SELECT name FROM branch WHERE id = $13) END
        WHERE id = $1
        "#,
        invoice_id,
        input.target_date,
        input.branch_id,
        input.discount,
        input.discount_unit.as_str(),
        input.customer_id,
        total_price,
        gift_card_redeemed,
        urgent_charge,
        input.collection_method.as_str(),
        taxable_amount,
        vat_amount,
        input.issuing_branch_id,
        input.delivery_charge,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

pub async fn is_production_location(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query_scalar!(
        "SELECT EXISTS(SELECT 1 FROM branch WHERE id = $1 AND is_active AND produces_orders) AS \"usable!\"",
        location_id,
    ).fetch_one(&mut **tx).await?)
}

pub async fn is_stock_location(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM branch WHERE id=$1 AND is_active AND holds_stock)",
    )
    .bind(location_id)
    .fetch_one(&mut **tx)
    .await
}

/// Whether a location is eligible now or is already saved on this invoice.
pub async fn invoice_location_usable(
    tx: &mut sqlx::PgTransaction<'_>,
    location_id: Uuid,
    receiving: bool,
    invoice_id: Option<Uuid>,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM branch b WHERE b.id=$1 AND
            ((b.is_active AND b.receives_orders) OR EXISTS(
                SELECT 1 FROM invoices i WHERE i.id=$3 AND
                CASE WHEN $2 THEN i.branch_id ELSE i.issuing_branch_id END = b.id)))",
    )
    .bind(location_id)
    .bind(receiving)
    .bind(invoice_id)
    .fetch_one(&mut **tx)
    .await
}

/// Material metadata is stored on the sale rather than read from the catalog
/// later, keeping old receipts stable when a material is renamed.
pub async fn insert_material_item(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    line: &CreateMaterialLineInput,
    unit_price: f64,
) -> Result<Uuid, sqlx::Error> {
    let row = sqlx::query!(
        r#"INSERT INTO invoice_items
            (invoice_id, kind, material_id, branch_id, description, unit, quantity, unit_price, line_total)
        SELECT $1, 'material', id, $3, name, unit, $4::float8, $5::float8, $6::float8
        FROM materials WHERE id = $2
        RETURNING id"#,
        invoice_id, line.material_id, line.branch_id, line.quantity, unit_price, line.line_total,
    ).fetch_optional(&mut **tx).await?;
    row.map(|row| row.id).ok_or(sqlx::Error::RowNotFound)
}

async fn material_lines(
    conn: &mut sqlx::PgConnection,
    invoice_id: Uuid,
) -> Result<Vec<InvoiceEditMaterialLine>, sqlx::Error> {
    sqlx::query_as!(InvoiceEditMaterialLine,
        r#"SELECT ii.id AS original_item_id, ii.material_id, ii.description AS material_name, ii.unit AS "unit!",
            ii.branch_id, b.name AS branch_name, ii.quantity::float8 AS "quantity!",
            ii.line_total::float8 AS "line_total!", ms.quantity::float8 AS stock_quantity
        FROM invoice_items ii
        LEFT JOIN branch b ON b.id = ii.branch_id
        LEFT JOIN material_stock ms ON ms.material_id = ii.material_id AND ms.branch_id = ii.branch_id
        WHERE ii.invoice_id = $1 AND ii.kind = 'material' ORDER BY ii.id"#,
        invoice_id,
    ).fetch_all(&mut *conn).await
}

pub struct OldMaterialLine {
    pub material_id: Option<Uuid>,
    pub branch_id: Option<Uuid>,
    pub quantity: f64,
}

pub async fn old_material_lines(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<OldMaterialLine>, sqlx::Error> {
    sqlx::query_as!(
        OldMaterialLine,
        r#"SELECT material_id, branch_id, quantity::float8 AS "quantity!"
        FROM invoice_items WHERE invoice_id = $1 AND kind = 'material'"#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub async fn sold_card_has_deliveries(
    tx: &mut sqlx::PgTransaction<'_>,
    id: Uuid,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM notifications WHERE gift_card_id=$1 AND approved_at IS NOT NULL)",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?)
}

/// The invoice lock held by the caller protects these original pricing inputs.
pub async fn saved_order_prices(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<super::types::SavedOrderPricing>, sqlx::Error> {
    sqlx::query_as!(
        super::types::SavedOrderPricing,
        r#"SELECT id, invoice_package_id, material_source, material_id, material_amount::float8 AS "material_amount!",
            is_urgent, thobe_type, f_pocket, s_pocket, collar, sleeve, patti, emd,
            base_price::float8 AS "base_price!", price::float8 AS "price!",
            urgent_charge::float8 AS "urgent_charge!"
        FROM orders WHERE invoice_id = $1"#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub async fn original_item_ids(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<(Uuid, String)>, sqlx::Error> {
    Ok(sqlx::query!(
        "SELECT id, kind FROM invoice_items WHERE invoice_id = $1",
        invoice_id
    )
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .map(|row| (row.id, row.kind))
    .collect())
}

/// The packages as sold: price and contents come from the invoice's own rows,
/// so a later catalog edit cannot rewrite them. The allowed fabrics are the
/// catalog's current ones plus any this sale already used.
pub async fn edit_packages<'e>(
    db: impl sqlx::PgExecutor<'e>,
    invoice_id: Uuid,
) -> Result<Vec<InvoiceEditPackage>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"
        SELECT
            k.id,
            k.package_id,
            k.name,
            k.price::float8 AS "price!",
            (SELECT count(*) FROM orders o WHERE o.invoice_package_id = k.id) AS "thobe_count!",
            COALESCE((
                SELECT json_agg(json_build_object(
                    'productId', ii.product_id,
                    'name', ii.description,
                    'quantity', ii.quantity,
                    'shareTotal', ii.line_total,
                    'familyId', ii.package_family_id,
                    'branchId', ii.branch_id,
                    'branchName', b.name
                ) ORDER BY ii.id)
                FROM invoice_items ii
                LEFT JOIN branch b ON b.id = ii.branch_id
                WHERE ii.invoice_package_id = k.id
            ), '[]') AS "products!: sqlx::types::Json<Vec<InvoiceEditPackageProduct>>",
            COALESCE((
                SELECT json_agg(json_build_object(
                    'familyId', f.id,
                    'name', f.name,
                    'variants', (
                        SELECT COALESCE(json_agg(json_build_object(
                            'productId', v.id,
                            'name', v.name,
                            'unitPrice', COALESCE(v.unit_price, f.unit_price)
                        ) ORDER BY v.id), '[]')
                        FROM products v
                        -- Active variants, plus any this sale holds for the
                        -- item, even if since retired or moved elsewhere.
                        WHERE (v.family_id = f.id AND v.is_active)
                           OR EXISTS (
                              SELECT 1 FROM invoice_items sold
                              WHERE sold.invoice_package_id = k.id
                                AND sold.package_family_id = f.id
                                AND sold.product_id = v.id
                          )
                    )
                ) ORDER BY f.name)
                FROM product_families f
                WHERE f.id IN (
                    SELECT package_family_id FROM invoice_items
                    WHERE invoice_package_id = k.id
                )
            ), '[]') AS "families!: sqlx::types::Json<Vec<InvoiceEditPackageFamily>>",
            k.min_fabric_price::float8 AS min_fabric_price,
            k.max_fabric_price::float8 AS max_fabric_price,
            ARRAY(
                SELECT DISTINCT material_id FROM orders
                WHERE invoice_package_id = k.id AND material_id IS NOT NULL
            ) AS "kept_material_ids!: Vec<Uuid>"
        FROM invoice_packages k
        WHERE k.invoice_id = $1
        ORDER BY k.id
        "#,
        invoice_id,
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| InvoiceEditPackage {
            key: row.id,
            original_package_id: row.id,
            package_id: row.package_id,
            name: row.name,
            price: row.price,
            thobe_count: row.thobe_count,
            products: row.products.0,
            families: row.families.0,
            min_fabric_price: row.min_fabric_price,
            max_fabric_price: row.max_fabric_price,
            kept_material_ids: row.kept_material_ids,
        })
        .collect())
}

pub async fn insert_invoice_package(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    package_id: Uuid,
    name: &str,
    price: f64,
    fabric_price: crate::features::packages::types::FabricPriceRange,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar!(
        r#"INSERT INTO invoice_packages
            (invoice_id, package_id, name, price, min_fabric_price, max_fabric_price)
        VALUES ($1, $2, $3, $4::float8, $5::float8, $6::float8) RETURNING id"#,
        invoice_id,
        package_id,
        name,
        price,
        fabric_price.min,
        fabric_price.max,
    )
    .fetch_one(&mut **tx)
    .await
}

/// Runs after the orders and items pointing at these rows are gone.
pub async fn delete_invoice_packages(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "DELETE FROM invoice_packages WHERE invoice_id = $1",
        invoice_id
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// The lifecycle facts an edit must carry onto a rebuilt order: its quotable
/// number, readiness state, and whether any production work has touched it.
pub struct OrderLifecycle {
    pub order_id: Uuid,
    pub order_number: i64,
    pub status: String,
    pub ready_at: Option<DateTime<Utc>>,
    pub ready_by: Option<String>,
    pub readiness_version: i64,
    pub ready_location_id: Option<Uuid>,
    pub production_branch_id: Option<Uuid>,
    pub has_production: bool,
}

pub async fn order_lifecycle(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<OrderLifecycle>, sqlx::Error> {
    sqlx::query_as!(
        OrderLifecycle,
        r#"
        SELECT o.id AS order_id, o.order_number, o.status, o.ready_at, o.ready_by,
               o.readiness_version, o.ready_location_id, o.production_branch_id,
               (o.status = 'ready'
                OR EXISTS(SELECT 1 FROM order_stage_progress p WHERE p.order_id = o.id)
                OR EXISTS(SELECT 1 FROM order_stage_assignments a WHERE a.order_id = o.id)
                OR EXISTS(SELECT 1 FROM order_repairs r WHERE r.order_id = o.id)) AS "has_production!"
        FROM orders o WHERE o.invoice_id = $1 ORDER BY o.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub struct StageProgressRow {
    pub id: Uuid,
    pub order_id: Uuid,
    pub stage_id: Uuid,
    pub status: String,
    pub completed_at: DateTime<Utc>,
    pub location_id: Option<Uuid>,
    pub notes: Option<String>,
}

pub async fn stage_progress_rows(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<StageProgressRow>, sqlx::Error> {
    sqlx::query_as!(
        StageProgressRow,
        r#"
        SELECT p.id, p.order_id, p.stage_id, p.status, p.completed_at, p.location_id, p.notes
        FROM order_stage_progress p JOIN orders o ON o.id = p.order_id
        WHERE o.invoice_id = $1 ORDER BY p.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub struct AssignmentRow {
    pub id: Uuid,
    pub order_id: Uuid,
    pub stage_id: Uuid,
    pub assignee_id: String,
    pub assignee_name: String,
    pub assigned_at: DateTime<Utc>,
}

pub async fn assignment_rows(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<AssignmentRow>, sqlx::Error> {
    sqlx::query_as!(
        AssignmentRow,
        r#"
        SELECT a.id, a.order_id, a.stage_id, a.assignee_id, a.assignee_name, a.assigned_at
        FROM order_stage_assignments a JOIN orders o ON o.id = a.order_id
        WHERE o.invoice_id = $1 ORDER BY a.id
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

/// Payments tied to a specific garment (per-pickup collections). Advances and
/// till payments carry no order and are unaffected by the rebuild.
pub async fn order_payment_links(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<(Uuid, Uuid)>, sqlx::Error> {
    Ok(sqlx::query!(
        r#"
        SELECT p.id AS payment_id, p.order_id AS "order_id!"
        FROM invoice_payments p JOIN orders o ON o.id = p.order_id
        WHERE o.invoice_id = $1 AND p.order_id IS NOT NULL
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .map(|row| (row.payment_id, row.order_id))
    .collect())
}

pub async fn delete_stage_progress(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        DELETE FROM order_stage_progress p USING orders o
        WHERE p.order_id = o.id AND o.invoice_id = $1
        "#,
        invoice_id,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn delete_assignments(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        DELETE FROM order_stage_assignments a USING orders o
        WHERE a.order_id = o.id AND o.invoice_id = $1
        "#,
        invoice_id,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn restore_stage_progress(
    tx: &mut sqlx::PgTransaction<'_>,
    row: &StageProgressRow,
    order_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO order_stage_progress (id, order_id, stage_id, status, completed_at, location_id, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
        row.id,
        order_id,
        row.stage_id,
        row.status,
        row.completed_at,
        row.location_id,
        row.notes,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn restore_assignment(
    tx: &mut sqlx::PgTransaction<'_>,
    row: &AssignmentRow,
    order_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO order_stage_assignments (id, order_id, stage_id, assignee_id, assignee_name, assigned_at)
        VALUES ($1, $2, $3, $4, $5, $6)
        "#,
        row.id,
        order_id,
        row.stage_id,
        row.assignee_id,
        row.assignee_name,
        row.assigned_at,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Reapply a garment's quotable number and readiness state to its rebuilt row.
/// Done after production rows are restored so the readiness triggers do not
/// immediately reset a carried `ready` state back to pending.
/// Puts the garment's number and readiness back on its rebuilt row. A ready
/// garment whose production location the edit changed goes back to pending
/// with a new readiness version, as the readiness trigger would have done had
/// the location been changed on the original row.
pub async fn carry_order_lifecycle(
    tx: &mut sqlx::PgTransaction<'_>,
    order_id: Uuid,
    lifecycle: &OrderLifecycle,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        WITH carried AS (
            SELECT $3::text = 'ready' AND production_branch_id IS DISTINCT FROM $8::uuid AS moved
            FROM orders WHERE id = $1
        )
        UPDATE orders
        SET order_number = $2,
            status = CASE WHEN carried.moved THEN 'pending' ELSE $3::text END,
            ready_at = CASE WHEN carried.moved THEN NULL ELSE $4::timestamptz END,
            ready_by = CASE WHEN carried.moved THEN NULL ELSE $5::text END,
            readiness_version = CASE WHEN carried.moved THEN $6::bigint + 1 ELSE $6::bigint END,
            ready_location_id = CASE WHEN carried.moved THEN NULL ELSE $7::uuid END
        FROM carried
        WHERE id = $1
        "#,
        order_id,
        lifecycle.order_number,
        lifecycle.status,
        lifecycle.ready_at,
        lifecycle.ready_by,
        lifecycle.readiness_version,
        lifecycle.ready_location_id,
        lifecycle.production_branch_id,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn remap_payment_order(
    tx: &mut sqlx::PgTransaction<'_>,
    payment_id: Uuid,
    order_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE invoice_payments SET order_id = $2 WHERE id = $1",
        payment_id,
        order_id,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// One recorded creation or edit, with the field-level diff it produced.
#[derive(sqlx::FromRow)]
pub struct InvoiceEditEvent {
    pub id: Uuid,
    pub event_type: String,
    pub occurred_at: DateTime<Utc>,
    pub actor: Option<String>,
    pub changes: sqlx::types::Json<Vec<FieldChange>>,
    pub total_before: Option<f64>,
    pub total_after: Option<f64>,
}

pub async fn insert_edit_event(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
    event_type: &str,
    actor: Option<&str>,
    changes: &[FieldChange],
    total_before: Option<f64>,
    total_after: Option<f64>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO invoice_edit_events
            (invoice_id, event_type, actor, changes, total_before, total_after, occurred_at)
        -- Dated when written, after the invoice lock, so queued edits keep
        -- their order (see insert_payment_correction).
        VALUES ($1, $2, $3, $4, $5::float8, $6::float8, clock_timestamp())
        "#,
    )
    .bind(invoice_id)
    .bind(event_type)
    .bind(actor)
    .bind(sqlx::types::Json(changes))
    .bind(total_before)
    .bind(total_after)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn list_edit_events(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<InvoiceEditEvent>, sqlx::Error> {
    sqlx::query_as!(
        InvoiceEditEvent,
        r#"
        SELECT id, event_type, occurred_at, actor,
               changes AS "changes!: sqlx::types::Json<Vec<FieldChange>>",
               total_before::float8 AS "total_before?",
               total_after::float8 AS "total_after?"
        FROM invoice_edit_events WHERE invoice_id = $1 ORDER BY occurred_at, id
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

pub async fn invoice_created(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Option<(DateTime<Utc>, Option<String>)>, sqlx::Error> {
    Ok(sqlx::query!(
        "SELECT created_at, created_by FROM invoices WHERE id = $1",
        invoice_id,
    )
    .fetch_optional(&mut **tx)
    .await?
    .map(|row| (row.created_at, row.created_by)))
}

pub struct CollectedOrder {
    pub order_id: Uuid,
    pub order_number: i64,
    pub collected_at: DateTime<Utc>,
}

pub async fn collected_orders(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<CollectedOrder>, sqlx::Error> {
    sqlx::query_as!(
        CollectedOrder,
        r#"
        SELECT id AS order_id, order_number, collected_at AS "collected_at!"
        FROM orders
        WHERE invoice_id = $1 AND status = 'collected' AND collected_at IS NOT NULL
        ORDER BY collected_at, id
        "#,
        invoice_id,
    )
    .fetch_all(&mut **tx)
    .await
}

#[derive(sqlx::FromRow)]
pub struct CollectionUndo {
    pub id: Uuid,
    pub order_id: Uuid,
    pub order_number: i64,
    pub collected_at: Option<DateTime<Utc>>,
    pub reason: String,
    pub actor: String,
    pub occurred_at: DateTime<Utc>,
}

pub async fn collection_undos(
    tx: &mut sqlx::PgTransaction<'_>,
    invoice_id: Uuid,
) -> Result<Vec<CollectionUndo>, sqlx::Error> {
    sqlx::query_as("SELECT id, order_id, order_number, collected_at, reason, actor, occurred_at FROM order_collection_undos WHERE invoice_id = $1 ORDER BY occurred_at, id")
        .bind(invoice_id)
        .fetch_all(&mut **tx)
        .await
}
