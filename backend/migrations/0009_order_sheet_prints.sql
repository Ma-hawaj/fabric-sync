-- The production sheet each order was last printed on, so staff can see which
-- orders have no paper in the workshop and which were changed after printing.

-- A fingerprint of what the order's sheet tells the workshop: measurements,
-- fabric, designs, notes, urgency, promised date and where it is collected.
-- Money is left out on purpose — a payment changes the balance on the sheet but
-- not the garment. Blank and NULL count as the same. The fabric counts as it is
-- written on the sheet (its SKU, or its name without one), since that is what the
-- workshop looks for on the shelf. A design counts by its slug alone: a renamed
-- option or a new picture of it is still the same design, and must not send
-- every open order that uses it back to the printer. The order list compares
-- this with the printed one, so changing the fields here makes every sheet
-- already printed read as changed.
CREATE FUNCTION order_sheet_version(o orders, i invoices) RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT md5(jsonb_build_array(
        o.measurement_id,
        o.material_source,
        o.material_id,
        (SELECT COALESCE(NULLIF(m.sku, ''), m.name) FROM materials m WHERE m.id = o.material_id),
        NULLIF(btrim(o.customer_material_description), ''),
        o.material_amount,
        NULLIF(btrim(o.thobe_type), ''),
        NULLIF(btrim(o.collar), ''),
        NULLIF(btrim(o.sleeve), ''),
        NULLIF(btrim(o.f_pocket), ''),
        NULLIF(btrim(o.s_pocket), ''),
        NULLIF(btrim(o.patti), ''),
        NULLIF(btrim(o.emd), ''),
        NULLIF(btrim(o.more_details), ''),
        o.is_urgent,
        i.target_date,
        i.collection_method,
        i.branch_id
    )::text)
$$;

-- One row per order whose sheet staff confirmed printing, or said isn't needed;
-- a reprint replaces it. Keyed by the order number, with no foreign key, because an invoice edit
-- rebuilds its orders under new ids and only the number survives.
CREATE TABLE order_sheet_prints (
    order_number BIGINT PRIMARY KEY,
    -- NULL for an order never printed, whose row only holds the dismissal below.
    sheet_version TEXT,
    -- NULL for an order never printed, or for an order that was here before prints were recorded.
    printed_at TIMESTAMPTZ,
    printed_by TEXT,
    -- Staff deciding that an order needs no sheet: never printed, or changed since
    -- this print. Kept beside the print, not as one: nothing came out of the printer. It
    -- covers only the version it was given for, so a later change asks for a new
    -- sheet again, and printing clears it.
    dismissed_version TEXT,
    dismissed_at TIMESTAMPTZ,
    dismissed_by TEXT,
    CONSTRAINT order_sheet_prints_dismissal_check CHECK (
        num_nonnulls(dismissed_version, dismissed_at, dismissed_by) IN (0, 3)
    ),
    CONSTRAINT order_sheet_prints_reason_check CHECK (
        sheet_version IS NOT NULL
        OR (dismissed_version IS NOT NULL AND num_nonnulls(printed_at, printed_by) = 0)
    )
);

-- Records an order's sheet as printed, at an unknown time, whether or not work
-- on it has started. For orders this system never saw printed: those here
-- before this migration, and imports. NULL covers every order.
CREATE FUNCTION assume_order_sheets_printed(only_order UUID DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO order_sheet_prints (order_number, sheet_version)
    SELECT o.order_number, order_sheet_version(o, i)
    FROM orders o
    JOIN invoices i ON i.id = o.invoice_id
    WHERE only_order IS NULL OR o.id = only_order
    ON CONFLICT (order_number) DO NOTHING
$$;

SELECT assume_order_sheets_printed();
