-- Fresh-database baseline: locations, sales, production, and collection.

-- A physical location. It can be a branch where customers collect finished
-- orders, a material warehouse, a production workshop, or a combination.
-- These capabilities are independent; holding stock does not imply production.
-- Deactivating a location hides it from selection pickers without touching the
-- stock rows and invoices that still reference it.
CREATE TABLE branch (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL UNIQUE,
    receives_orders BOOLEAN NOT NULL DEFAULT TRUE,
    holds_stock BOOLEAN NOT NULL DEFAULT TRUE,
    produces_orders BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE customers (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    -- Staff quote C-<number>; UUIDs remain relational keys. Assigned by the
    -- insert trigger below; imports may supply the customer's latest legacy
    -- Measurement No instead.
    customer_number BIGINT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    mobile_no TEXT NOT NULL,
    address TEXT,
    whatsapp_notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (name, mobile_no)
);

-- Customer numbers come from a counter row rather than a sequence, as invoice
-- numbers do. A sequence never gives a value back, so every insert that rolled
-- back (an invoice for a new customer refused later in its transaction, a
-- duplicate name + phone) would skip a number; the counter is updated inside
-- the inserting transaction, so a rollback returns it. Concurrent customer
-- creations serialise on the row until they commit, so it is a lock: a
-- transaction that may create a customer takes it before any other lock
-- (`customers::repository::lock_customer_numbers`, and first in the importer).
CREATE TABLE customer_number_counter (
    -- One row; the constant key keeps a second from being added.
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    last_number BIGINT NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);
INSERT INTO customer_number_counter DEFAULT VALUES;

-- An explicit number (imports) is kept, and the counter moves up to it so the
-- app carries on from there.
CREATE FUNCTION assign_customer_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.customer_number IS NULL THEN
        UPDATE customer_number_counter SET last_number = last_number + 1
        RETURNING last_number INTO NEW.customer_number;
    ELSE
        UPDATE customer_number_counter
        SET last_number = GREATEST(last_number, NEW.customer_number);
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER customers_assign_number BEFORE INSERT ON customers
    FOR EACH ROW EXECUTE FUNCTION assign_customer_number();

-- The number is the customer's permanent identity: printed on measurement IDs
-- (C-6216-001) and quoted by staff.
CREATE FUNCTION preserve_customer_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.customer_number IS DISTINCT FROM OLD.customer_number THEN
        RAISE EXCEPTION 'customer numbers cannot be changed'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER customers_preserve_number BEFORE UPDATE OF customer_number ON customers
    FOR EACH ROW EXECUTE FUNCTION preserve_customer_number();

-- A fabric family ("Zabrjad") groups the colours of one fabric ("Zabrjad 1",
-- "Zabrjad 2", ...) and owns the junior/normal/large price they share.
-- Repricing a family reprices every colour without its own price; issued
-- invoices are unaffected because they snapshot unit prices.
CREATE TABLE material_families (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    junior_price NUMERIC(10, 2) CHECK (junior_price >= 0),
    normal_price NUMERIC(10, 2) CHECK (normal_price >= 0),
    large_price NUMERIC(10, 2) CHECK (large_price >= 0),
    CHECK ((junior_price IS NULL AND normal_price IS NULL AND large_price IS NULL)
        OR (junior_price IS NOT NULL AND normal_price IS NOT NULL AND large_price IS NOT NULL))
);

-- One family per name, ignoring case: "Zabrjad" and "ZABRJAD" are one fabric.
CREATE UNIQUE INDEX material_families_name_key ON material_families (lower(name));

CREATE TABLE materials (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL,
    -- Unique, like products.sku: a scanned barcode resolves to one material
    -- by its SKU. Blank SKUs are stored as NULL, which never collide.
    sku TEXT UNIQUE,
    unit TEXT NOT NULL DEFAULT 'meters',
    -- The family this colour belongs to; NULL for a material outside any
    -- family, which prices itself.
    family_id UUID REFERENCES material_families(id),
    -- A colour's own price: an optional override of its family's. The price
    -- a colour sells at is COALESCE(colour, family).
    junior_price NUMERIC(10, 2) CHECK (junior_price >= 0),
    normal_price NUMERIC(10, 2) CHECK (normal_price >= 0),
    large_price NUMERIC(10, 2) CHECK (large_price >= 0),
    CHECK ((junior_price IS NULL AND normal_price IS NULL AND large_price IS NULL)
        OR (junior_price IS NOT NULL AND normal_price IS NOT NULL AND large_price IS NOT NULL))
);

-- A material can be stocked at more than one location (branch), so stock is
-- tracked per material/location pair rather than as a single quantity.
--
-- Reorder levels are per item *and* location for the same reason: a busy
-- branch and a back-room store need different levels for the same fabric. A
-- row is low when its quantity is at or below its level. Every row starts at
-- 10; staff can change it per location, or clear it (NULL) for "never low".
-- Every change to `quantity` is recorded in stock_movements (below) by the
-- trigger in 0003_readiness_and_revisions.sql.
CREATE TABLE material_stock (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    material_id UUID NOT NULL REFERENCES materials(id),
    branch_id UUID NOT NULL REFERENCES branch(id),
    quantity NUMERIC(10, 2) NOT NULL DEFAULT 0,
    reorder_level NUMERIC(10, 2) DEFAULT 10 CHECK (reorder_level >= 0),
    UNIQUE (material_id, branch_id)
);

-- An invoice is settled through any number of payments — advances at
-- creation, per-pickup payments as orders are collected, till payments in
-- between — each its own row in invoice_payments below. The invoices table
-- preserves the original sale total. Settlement is derived from payments,
-- gift card tender, return/cancellation credits and refund payouts below.
CREATE TABLE invoices (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    -- A tax invoice has to carry a human-readable number and the moment it was
    -- issued. The uuidv7 primary key is neither: it is not something a customer
    -- can quote back, and a bare DATE would lose the time of day, so the
    -- timestamp in the printed document's QR code would otherwise have to
    -- invent midnight.
    -- Human-readable number, one series per kind (INV-n for sales, REP-n for
    -- repairs). Filled by the trigger below when the insert leaves it out.
    invoice_number BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    total_price NUMERIC(10, 2) NOT NULL DEFAULT 0,
    -- Original tax basis: rate changes must never rewrite issued invoices.
    vat_rate NUMERIC(7, 6) NOT NULL CHECK (vat_rate BETWEEN 0 AND 1),
    taxable_amount NUMERIC(10, 2) NOT NULL CHECK (taxable_amount >= 0),
    vat_amount NUMERIC(10, 2) NOT NULL CHECK (vat_amount >= 0),
    -- Server-set at creation and immutable afterwards: staff never enter this.
    -- What they do promise is target_date below, the editable delivery date.
    invoice_date TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- When the garment is promised for, if at all. Staff-editable, unlike
    -- invoice_date above; blank means no committed pickup.
    target_date DATE,
    -- Computed sum of the individual order charges, kept for invoice totals.
    urgent_charge NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (urgent_charge >= 0),
    collection_method TEXT NOT NULL DEFAULT 'pickup'
        CHECK (collection_method IN ('delivery', 'pickup')),
    -- VAT-inclusive delivery fee saved at issue; pickup invoices have no fee.
    delivery_charge NUMERIC(10, 2) NOT NULL DEFAULT 0
        CHECK (delivery_charge >= 0 AND (collection_method = 'delivery' OR delivery_charge = 0)),
    -- Customer pickup destination; unused for delivery invoices.
    branch_id UUID REFERENCES branch(id),
    -- Issuing is independent of fulfilment. Keep the issued branch name stable
    -- if the location is renamed later, and leave unknown issuers nullable.
    issuing_branch_id UUID REFERENCES branch(id),
    issuing_branch_name TEXT,
    discount NUMERIC(10, 2) NOT NULL DEFAULT 0,
    discount_unit TEXT NOT NULL DEFAULT 'amount' CHECK (discount_unit IN ('amount', 'percent')),
    -- A tailoring invoice finds its customer through orders → measurements, but
    -- a sale of only products or gift cards has no orders to go through. This
    -- names the buyer directly for those; it stays NULL on ordinary invoices.
    customer_id UUID REFERENCES customers(id),
    -- A gift card is tender rather than a discount, so total_price stays the
    -- gross amount charged and this sits alongside the ledger instead of
    -- reducing the total. It is a settlement channel next to the payments
    -- below, so what the customer actually hands over to clear the invoice is
    -- total_price - gift_card_redeemed.
    gift_card_redeemed NUMERIC(10, 2) NOT NULL DEFAULT 0,
    notification_revision BIGINT NOT NULL DEFAULT 0,
    readiness_generation BIGINT NOT NULL DEFAULT 0,
    -- Authenticated staff subject. NULL when an imported sale has no actor.
    created_by TEXT,
    -- A repair is billed on its own invoice, separate from the sale it repairs:
    -- the original tax invoice is already issued and must not be rewritten.
    kind TEXT NOT NULL DEFAULT 'sale' CHECK (kind IN ('sale', 'repair'))
);

-- A counter rather than a sequence: it rolls back with a failed insert, so the
-- series has no gaps. Inserts of one kind queue on its row until commit.
CREATE TABLE invoice_number_counters (
    kind TEXT PRIMARY KEY CHECK (kind IN ('sale', 'repair')),
    last_number BIGINT NOT NULL DEFAULT 0
);
INSERT INTO invoice_number_counters (kind) VALUES ('sale'), ('repair');

CREATE UNIQUE INDEX invoices_kind_number_key ON invoices (kind, invoice_number);

-- An explicit number (imported receipts) is kept, and the counter moves up to
-- it so the app carries on from there.
CREATE FUNCTION assign_invoice_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.invoice_number IS NULL THEN
        UPDATE invoice_number_counters SET last_number = last_number + 1
        WHERE kind = NEW.kind
        RETURNING last_number INTO NEW.invoice_number;
    ELSE
        UPDATE invoice_number_counters
        SET last_number = GREATEST(last_number, NEW.invoice_number)
        WHERE kind = NEW.kind;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER invoices_assign_number BEFORE INSERT ON invoices
    FOR EACH ROW EXECUTE FUNCTION assign_invoice_number();

CREATE TABLE measurements (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    customer_id UUID NOT NULL REFERENCES customers(id),
    -- Assigned by the insert trigger below, independently for each customer.
    measurement_number BIGINT NOT NULL,
    measurement_date DATE NOT NULL DEFAULT CURRENT_DATE,

    -- Three decimal places preserve eighth-inch measurements (⅛ = 0.125),
    -- while keeping the original four digits for the whole-number part.
    front_height NUMERIC(7, 3),
    back_height NUMERIC(7, 3),
    chest NUMERIC(7, 3),
    waist NUMERIC(7, 3),
    hip NUMERIC(7, 3),
    shoulder NUMERIC(7, 3),
    shoulder_down NUMERIC(7, 3),
    -- Free text: the sheet writes two sleeves ("26/26 ½") or notes.
    sleeve_length TEXT,
    neck_size NUMERIC(7, 3),
    open_hand NUMERIC(7, 3),
    chest_up NUMERIC(7, 3),
    cuff_width NUMERIC(7, 3),
    cuff_size NUMERIC(7, 3),
    neck_width NUMERIC(7, 3),
    -- Free text: armholes are sometimes written as two numbers ("22 - 33").
    armhole TEXT,
    fo_width NUMERIC(7, 3),
    fo NUMERIC(7, 3),
    -- Free text: bottom widths are often written as sums ("30 + 5 ½").
    bottom TEXT,
    bottom_fold NUMERIC(7, 3),
    full_body NUMERIC(7, 3),
    -- Free text: written as a range ("7 - 17 ½").
    sleeve_half TEXT,
    open_fold NUMERIC(7, 3),
    front_pocket_length NUMERIC(7, 3),
    front_pocket_length_by_width TEXT,
    side_pocket NUMERIC(7, 3),
    side_pocket_length_by_width TEXT,
    mobile_pocket_length_by_width TEXT,
    -- Record-level details rather than lengths: what was measured (the
    -- customer's body, an existing thobe, a sample) and custom fit text.
    -- Nullable so rows written before these existed keep reading — every
    -- new write has to set them (see validate_measurement).
    type TEXT CHECK (type IN ('body', 'thobe', 'sample')),
    fit TEXT,
    -- Free-form remarks. The legacy import keeps what a cell said before it
    -- was reduced to a number here (e.g. a sleeve half written "7 - 17 ½").
    notes TEXT,
    CONSTRAINT measurements_number_positive CHECK (measurement_number > 0),
    CONSTRAINT measurements_customer_number_key UNIQUE (customer_id, measurement_number)
);

-- Keep the counter even if a measurement is deleted so saved IDs are never reused.
CREATE TABLE customer_measurement_counters (
    customer_id UUID PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
    last_number BIGINT NOT NULL CHECK (last_number > 0)
);

CREATE FUNCTION assign_measurement_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.measurement_number IS NOT NULL THEN
        RAISE EXCEPTION 'measurement number is assigned automatically' USING ERRCODE = '23514';
    END IF;
    INSERT INTO customer_measurement_counters (customer_id, last_number)
    VALUES (NEW.customer_id, 1)
    ON CONFLICT (customer_id) DO UPDATE
        SET last_number = customer_measurement_counters.last_number + 1
    RETURNING last_number INTO NEW.measurement_number;
    RETURN NEW;
END $$;
CREATE TRIGGER measurements_assign_number BEFORE INSERT ON measurements
    FOR EACH ROW EXECUTE FUNCTION assign_measurement_number();

CREATE FUNCTION preserve_measurement_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.customer_id, NEW.measurement_number) IS DISTINCT FROM
       (OLD.customer_id, OLD.measurement_number) THEN
        RAISE EXCEPTION 'measurement identity cannot change' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER measurements_preserve_number BEFORE UPDATE OF customer_id, measurement_number
    ON measurements FOR EACH ROW EXECUTE FUNCTION preserve_measurement_number();

CREATE FUNCTION readable_measurement_id(customer_number BIGINT, measurement_number BIGINT)
RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT 'C-' || customer_number::text || '-' ||
        lpad(measurement_number::text, greatest(3, length(measurement_number::text)), '0')
$$;

-- A staff-edited bundle sold at one price: fixed products (package_products)
-- plus `thobe_count` garments cut from a shop fabric in the price range.
-- Retiring one with `is_active` leaves past sales alone.
CREATE TABLE packages (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL UNIQUE,
    price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
    thobe_count INTEGER NOT NULL DEFAULT 0 CHECK (thobe_count >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    -- Thobe fabrics qualify by their normal price; NULL leaves that end open.
    min_fabric_price NUMERIC(10, 2) CHECK (min_fabric_price >= 0),
    max_fabric_price NUMERIC(10, 2) CHECK (max_fabric_price >= 0),
    CHECK (min_fabric_price <= max_fabric_price)
);

-- One package as sold on an invoice, with its name and price at the time. Its
-- contents are ordinary orders and product lines pointing back here, each
-- priced at its share of `price`.
CREATE TABLE invoice_packages (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    package_id UUID NOT NULL REFERENCES packages(id),
    name TEXT NOT NULL,
    price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
    -- The fabric range as sold, so a later catalog edit cannot change it.
    min_fabric_price NUMERIC(10, 2),
    max_fabric_price NUMERIC(10, 2)
);

CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    measurement_id UUID NOT NULL REFERENCES measurements(id),
    material_source TEXT NOT NULL DEFAULT 'shop' CHECK (material_source IN ('shop', 'customer', 'unknown')),
    material_id UUID REFERENCES materials(id),
    customer_material_description TEXT,
    material_amount NUMERIC(10, 2) NOT NULL CHECK (material_amount > 0),
    CONSTRAINT orders_material_details_check CHECK (
        (material_source = 'shop' AND material_id IS NOT NULL AND customer_material_description IS NULL)
        OR
        (material_source = 'customer' AND material_id IS NULL
         AND customer_material_description IS NOT NULL
         AND length(btrim(customer_material_description)) > 0)
        OR
        (material_source = 'unknown' AND material_id IS NULL AND customer_material_description IS NULL)
    ),
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    price NUMERIC(10, 2) NOT NULL,
    base_price NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (base_price >= 0),
    is_urgent BOOLEAN NOT NULL DEFAULT false,
    urgent_charge NUMERIC(10, 2) NOT NULL DEFAULT 0,
    CONSTRAINT orders_urgent_charge_check
        CHECK ((is_urgent AND urgent_charge > 0) OR (NOT is_urgent AND urgent_charge = 0)),
    thobe_type TEXT,
    f_pocket TEXT,
    s_pocket TEXT,
    collar TEXT,
    sleeve TEXT,
    patti TEXT,
    emd TEXT,
    more_details TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'collected')),
    collected_at TIMESTAMPTZ,
    ready_at TIMESTAMPTZ,
    ready_by TEXT,
    readiness_version BIGINT NOT NULL DEFAULT 0,
    ready_location_id UUID REFERENCES branch(id),
    -- A garment handed to a tailor needs a number the tailor can quote back,
    -- just like the tax invoice it rides on. The uuidv7 primary key is not
    -- quotable, so the human-readable identity lives here instead.
    order_number BIGINT GENERATED BY DEFAULT AS IDENTITY UNIQUE,
    -- Where the garment is actually made, which is not necessarily where the
    -- customer collects it (that is the invoice's branch_id). NULL until
    -- production is assigned. When the two differ the garment has to be moved
    -- between locations, which is what a `requires_delivery` stage tracks.
    production_branch_id UUID REFERENCES branch(id),
    -- The stock deduction location is fixed even when production is reassigned.
    material_stock_branch_id UUID REFERENCES branch(id),
    -- Set when the garment was sold as part of a package.
    invoice_package_id UUID REFERENCES invoice_packages(id)
);

-- Every payment against an invoice, in the order it was taken: advances at
-- creation, per-pickup payments as orders are collected, till payments in
-- between. Defined after orders so a payment taken at a pickup can point at
-- it.
CREATE TABLE invoice_payments (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    -- The pickup this payment was taken at, when it was taken at one. NULL
    -- for advances and till payments not tied to a collection.
    order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
    amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
    -- Nullable: the app always records a method, but rows imported without a
    -- recorded method (see scripts/ingest_xlsm.py) keep NULL.
    payment_type TEXT CHECK (payment_type IN ('benefit', 'cash', 'card', 'coupon')),
    paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Required by the standalone payment API. Creation/collection/import
    -- writes use their existing transaction guards and leave both NULL.
    request_id UUID,
    request_hash BYTEA CHECK (octet_length(request_hash) = 32),
    CHECK ((request_id IS NULL) = (request_hash IS NULL)),
    UNIQUE (invoice_id, request_id),
    -- Staff who accepted this payment; imports may have no recorded actor.
    recorded_by TEXT
);

-- A field-level audit trail of invoice creation and edits. Edits rebuild an
-- invoice's lines, so without this the previous state is unrecoverable; the
-- event row records who changed what and the totals on each side of the edit.
-- Payments, collections, returns and refunds are already immutable ledger rows
-- and are merged into the history read rather than duplicated here.
CREATE TABLE invoice_edit_events (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('created', 'edited')),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Authenticated staff subject; NULL for imports and legacy rows.
    actor TEXT,
    -- One entry per changed field: path, human label and the before/after
    -- display values (NULL renders as an empty value).
    changes JSONB NOT NULL DEFAULT '[]',
    total_before NUMERIC(10, 2),
    total_after NUMERIC(10, 2)
);

CREATE INDEX invoice_edit_events_invoice_idx
    ON invoice_edit_events(invoice_id, occurred_at DESC);

-- Manager corrections to recorded payments. A payment row is corrected in
-- place (or removed outright), so every balance, view and report that sums
-- invoice_payments stays correct with no filter to remember; this table is
-- the audit trail of what each payment was before, who changed it and why.
CREATE TABLE invoice_payment_corrections (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    -- No foreign key: a removed payment's row no longer exists.
    payment_id UUID NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('edited', 'removed')),
    amount_before NUMERIC(10, 2) NOT NULL,
    amount_after NUMERIC(10, 2) CHECK (amount_after > 0),
    payment_type_before TEXT,
    payment_type_after TEXT,
    -- The removed payment's idempotency key, so a late retry of the original
    -- request cannot quietly record the payment again.
    request_id UUID,
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    actor TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- The payment as first taken, which a correction never changes: the
    -- history shows the original payment at its own time, then the correction,
    -- even once the ledger row is gone.
    paid_at TIMESTAMPTZ NOT NULL,
    order_id UUID,
    recorded_by TEXT,
    CHECK ((action = 'removed') = (amount_after IS NULL))
);

CREATE INDEX invoice_payment_corrections_invoice_idx
    ON invoice_payment_corrections (invoice_id, occurred_at);
CREATE INDEX invoice_payment_corrections_request_idx
    ON invoice_payment_corrections (invoice_id, request_id)
    WHERE request_id IS NOT NULL;

-- The stages a garment passes through in production. Staff edit this list, so
-- it is a table rather than more values on orders.status — same reasoning as
-- `branch`, and the same retirement rule: is_active instead of a delete, so the
-- progress rows pointing at a retired stage stay readable.
CREATE TABLE order_stages (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL,
    -- Marks a stage that only applies when the garment changes location. It is
    -- treated as not applicable on an order produced where the customer
    -- collects, rather than left hanging as an unfinished step.
    requires_delivery BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

-- Records only the stages actually acted on. The checklist itself is derived by
-- overlaying these rows onto the live `order_stages` list, so adding or
-- retiring a stage takes effect on in-flight orders with no backfill, and
-- nothing has to be seeded when an invoice creates an order.
--
-- One checklist per order, covering the original build only — a repair is
-- tracked by its own record and status (see order_repairs below), not by a
-- second pass through these stages.
CREATE TABLE order_stage_progress (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    order_id UUID NOT NULL REFERENCES orders(id),
    stage_id UUID NOT NULL REFERENCES order_stages(id),
    -- 'skipped' is how a stage that doesn't apply to this particular garment is
    -- cleared without pretending it was done. Undoing a stage deletes the row
    -- rather than storing a third 'pending' value.
    status TEXT NOT NULL CHECK (status IN ('done', 'skipped')),
    completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Where a delivery stage delivered to. NULL on every other stage.
    location_id UUID REFERENCES branch(id),
    notes TEXT,
    UNIQUE (order_id, stage_id)
);

-- Who's responsible for a stage, independent of order_stage_progress: a stage
-- can be assigned before any work happens, so it can't be a column on rows
-- that only exist once a stage is done or skipped. One assignee at a time per
-- order/stage — assigning again overwrites rather than stacking, and there is
-- no repair_id here for the same reason order_stage_progress dropped it: a
-- repair is tracked by its own record, not a second pass through the stages.
--
-- assignee_id is TEXT rather than a foreign key because there is no local
-- user table yet (see features/users) — it is mocked pending real auth and a
-- Zitadel-backed directory. assignee_name is denormalized alongside it so a
-- past assignment still reads sensibly if that directory ever changes.
CREATE TABLE order_stage_assignments (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    order_id UUID NOT NULL REFERENCES orders(id),
    stage_id UUID NOT NULL REFERENCES order_stages(id),
    assignee_id TEXT NOT NULL,
    assignee_name TEXT NOT NULL,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (order_id, stage_id)
);

-- Who may be assigned to each production stage. One row per stage and
-- person; a stage with no rows can't be assigned to anyone. `user_id` is a
-- Zitadel subject as TEXT, like order_stage_assignments.assignee_id — names,
-- emails and avatars stay in Zitadel and are never copied here.
CREATE TABLE order_stage_workers (
    stage_id UUID NOT NULL REFERENCES order_stages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    PRIMARY KEY (stage_id, user_id)
);

-- Per-account user settings. One row per user; one nullable column per
-- preference, starting with the default location — future preferences add
-- columns, not tables. user_id is the Zitadel subject as TEXT rather than a
-- foreign key because there is no local user table (same precedent as
-- order_stage_assignments.assignee_id).
CREATE TABLE user_preferences (
    user_id TEXT PRIMARY KEY,
    default_location_id UUID REFERENCES branch(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A finished good sold as-is, as opposed to `materials`, which are raw fabric
-- consumed by a tailoring order. A product carries a list price because it
-- sells at one; an order's price is typed in per line instead. Deactivating a
-- product retires it without disturbing the invoice lines that reference it.
--
-- Sizes and colours of one product ("Shemagh S", "Shemagh M", …) are separate
-- products — each has its own SKU, stock, stock history and stocktake line —
-- grouped by a `product_families` row, like material colours by
-- `material_families`. The family owns the price; a variant's own
-- `unit_price` is an optional override, so the price it sells at is
-- COALESCE(variant, family). A package can offer "any variant of" a family.
CREATE TABLE product_families (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0)
);

-- One family per name, ignoring case, as for material families.
CREATE UNIQUE INDEX product_families_name_key ON product_families (lower(name));

CREATE TABLE products (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL,
    sku TEXT UNIQUE,
    -- NULL for a family variant without its own price; an ungrouped product
    -- always prices itself.
    family_id UUID REFERENCES product_families(id),
    unit_price NUMERIC(10, 2) CHECK (unit_price >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    CHECK (unit_price IS NOT NULL OR family_id IS NOT NULL)
);

-- Mirrors material_stock: a product can sit at more than one location, with
-- its own reorder level at each (default 10, NULL for "never low").
CREATE TABLE product_stock (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    product_id UUID NOT NULL REFERENCES products(id),
    branch_id UUID NOT NULL REFERENCES branch(id),
    quantity NUMERIC(10, 2) NOT NULL DEFAULT 0,
    reorder_level NUMERIC(10, 2) DEFAULT 10 CHECK (reorder_level >= 0),
    UNIQUE (product_id, branch_id)
);

-- One item of a package: either an exact product, or any variant of a
-- product family, chosen when the package is sold (a quantity of 2 may be
-- split across sizes).
CREATE TABLE package_products (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    package_id UUID NOT NULL REFERENCES packages(id),
    product_id UUID REFERENCES products(id),
    family_id UUID REFERENCES product_families(id),
    quantity NUMERIC(10, 2) NOT NULL CHECK (quantity > 0),
    CHECK ((product_id IS NULL) <> (family_id IS NULL)),
    UNIQUE (package_id, product_id),
    UNIQUE (package_id, family_id)
);

-- Stored value. `balance` is decremented as the card is spent across invoices,
-- so it outlives the sale that created it. The invoice that sold a card is
-- found through invoice_items rather than duplicated here.
CREATE TABLE gift_cards (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    code TEXT NOT NULL UNIQUE,
    initial_amount NUMERIC(10, 2) NOT NULL,
    balance NUMERIC(10, 2) NOT NULL,
    customer_id UUID REFERENCES customers(id),
    bought_for TEXT,
    recipient_phone TEXT,
    issued_by TEXT CHECK (issued_by IS NULL OR BTRIM(issued_by) <> ''),
    replaces_card_id UUID UNIQUE REFERENCES gift_cards(id),
    expires_on DATE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    CHECK (replaces_card_id IS NULL OR replaces_card_id <> id)
);

-- Follow replacement links to the original card without rewriting sale history.
-- UNION also bounds traversal if data outside the application contains a cycle.
CREATE FUNCTION gift_card_original_id(card_id UUID) RETURNS UUID
LANGUAGE SQL STABLE AS $$
    WITH RECURSIVE ancestors AS (
        SELECT id, replaces_card_id FROM gift_cards WHERE id = card_id
        UNION
        SELECT g.id, g.replaces_card_id FROM gift_cards g
        JOIN ancestors a ON g.id = a.replaces_card_id
    )
    SELECT id FROM ancestors WHERE replaces_card_id IS NULL
$$;

-- Audit trail of every redemption; gift_cards.balance is the running total the
-- redemptions add up to.
CREATE TABLE gift_card_redemptions (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    gift_card_id UUID NOT NULL REFERENCES gift_cards(id),
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    amount NUMERIC(10, 2) NOT NULL,
    redeemed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- A card can only be applied once per invoice; a repeat surfaces as a 409
    -- through the unique-violation mapping in error.rs.
    UNIQUE (gift_card_id, invoice_id)
);

-- Invoice lines that are not tailoring orders. These cannot live in `orders`,
-- whose measurement_id and material_id are NOT NULL and meaningless for a
-- retail sale. branch_id records where product or material stock came off;
-- material descriptions and units are snapshots of the sale. Gift cards have no stock.
CREATE TABLE invoice_items (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    kind TEXT NOT NULL CHECK (kind IN ('product', 'gift_card', 'material', 'repair')),
    product_id UUID REFERENCES products(id),
    gift_card_id UUID REFERENCES gift_cards(id),
    material_id UUID REFERENCES materials(id),
    unit TEXT,
    branch_id UUID REFERENCES branch(id),
    description TEXT NOT NULL,
    quantity NUMERIC(10, 2) NOT NULL DEFAULT 1,
    unit_price NUMERIC(10, 2) NOT NULL,
    line_total NUMERIC(10, 2) NOT NULL,
    -- Set on the product lines a package expanded into.
    invoice_package_id UUID REFERENCES invoice_packages(id)
        CHECK (invoice_package_id IS NULL OR kind = 'product'),
    -- On a packaged line that filled an "any variant of" item: the family it
    -- was chosen from, so an edit can swap it for another variant (a size
    -- exchange) while keeping the package as sold.
    package_family_id UUID REFERENCES product_families(id)
        CHECK (package_family_id IS NULL OR invoice_package_id IS NOT NULL),
    CHECK (
        (kind = 'product' AND product_id IS NOT NULL AND gift_card_id IS NULL AND material_id IS NULL)
        OR (kind = 'gift_card' AND gift_card_id IS NOT NULL AND product_id IS NULL AND material_id IS NULL)
        OR (kind = 'material' AND material_id IS NOT NULL AND product_id IS NULL
            AND gift_card_id IS NULL AND branch_id IS NOT NULL AND unit IS NOT NULL
            AND quantity > 0 AND unit_price >= 0)
        OR (kind = 'repair' AND product_id IS NULL AND gift_card_id IS NULL AND material_id IS NULL
            AND branch_id IS NULL)
    )
);


-- A finished order brought back for modification or repair. Each return is its
-- own record with its own status, so an order repaired twice keeps both
-- histories. Every repair is billed on a repair invoice (kind 'repair', one
-- 'repair' line per garment), free ones included, so the customer always gets
-- a document. The invoice is the only place the price lives: the quote, VAT, payments and
-- balance are all read from it, and handover money goes through the normal
-- invoice payment ledger. `fixed_measurement_id` points at the new measurement
-- row a repair's measurement fix created (if any), so the fix stays on record
-- for future orders; the order's own `measurement_id` snapshot never moves.
--
-- What is repaired is either a tailored garment (`order_id`) or a premade
-- product the customer bought (`product_item_id`, its line on the sale), which
-- often needs altering to fit. An invoice edit deletes and rebuilds the sale's
-- lines before pointing the repair at the rebuilt one, so that reference is
-- only checked at commit.
CREATE TABLE order_repairs (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    order_id UUID REFERENCES orders(id),
    product_item_id UUID REFERENCES invoice_items(id) DEFERRABLE INITIALLY DEFERRED,
    reason TEXT NOT NULL,
    reported_on DATE NOT NULL DEFAULT CURRENT_DATE,
    -- Several repairs can share one invoice (a customer usually brings back
    -- more than one garment), but each has its own line on it.
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    invoice_item_id UUID NOT NULL UNIQUE REFERENCES invoice_items(id),
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled', 'received')),
    completed_at TIMESTAMPTZ,
    received_at TIMESTAMPTZ,
    fixed_measurement_id UUID REFERENCES measurements(id) ON DELETE SET NULL,
    notes TEXT,
    CHECK (num_nonnulls(order_id, product_item_id) = 1)
);


-- Staff-editable thob design catalog: the choices inside each fixed
-- order slot (thobe type, collar, sleeve, front pocket, side pocket, patti, EMD).
--
-- The slots themselves stay fixed columns on `orders` — only the options
-- live here, one row each, mirroring `order_stages` and its retirement
-- rule: `is_active` retires an option without disturbing the orders that
-- already stored its slug. `orders` keeps storing the bare slug as TEXT
-- (no foreign key), so a legacy value that matches nothing still prints
-- as a text-only chip rather than disappearing.
--
-- Images live beside the row as BYTEA so the printed invoice stays
-- self-contained (rendered to `data:` URIs, like the old compiled-in
-- catalog). SVG sits beside the rasters the same way — the documents carry
-- the stored mime into the data URI, so vectors replace illustrations option
-- by option with no pipeline change. Seeded NULL: until staff upload an illustration the
-- documents fall back to the compiled-in catalog for the matching
-- section+slug, so this seed changes no printed output on its own.
--
-- One option per slot can be marked `is_default`; new invoices preselect it.
-- The partial unique index below makes that a database guarantee rather than
-- an application convention.
CREATE TABLE design_options (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    category TEXT NOT NULL CHECK (category IN
        ('thob_type', 'neck', 'sleeve', 'front_pocket', 'side_pocket', 'patti', 'emd')),
    slug TEXT NOT NULL,
    label TEXT NOT NULL,
    cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
    image BYTEA,
    image_mime TEXT NOT NULL DEFAULT 'image/webp',
    image_version BIGINT NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (category, slug)
);

CREATE UNIQUE INDEX design_options_one_default_per_category
    ON design_options (category)
    WHERE is_default;

-- Catalog rows and bundled illustrations live in backend/seeds/design_options.sql
-- and are loaded explicitly after migrations when the deployment needs them.

-- Credits and money paid back are separate, append-only ledgers. The original
-- sale, its payments, and its stock deductions remain an auditable history.
CREATE TABLE invoice_returns (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    request_id UUID NOT NULL,
    request_hash BYTEA NOT NULL CHECK (octet_length(request_hash) = 32),
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    amount NUMERIC(10, 2) NOT NULL CHECK (amount >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'return' CHECK (kind IN ('return', 'cancellation')),
    UNIQUE (invoice_id, request_id)
);

CREATE TABLE invoice_return_lines (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    return_id UUID NOT NULL REFERENCES invoice_returns(id),
    order_id UUID REFERENCES orders(id),
    item_id UUID REFERENCES invoice_items(id),
    description TEXT NOT NULL,
    quantity NUMERIC(10, 2) NOT NULL CHECK (quantity > 0),
    amount NUMERIC(10, 2) NOT NULL CHECK (amount >= 0),
    restocked BOOLEAN NOT NULL,
    restock_location_id UUID REFERENCES branch(id),
    CHECK (restocked = (restock_location_id IS NOT NULL)),
    CHECK ((order_id IS NULL) <> (item_id IS NULL)),
    CHECK (order_id IS NULL OR (quantity = 1 AND NOT restocked)),
    UNIQUE (return_id, order_id),
    UNIQUE (return_id, item_id)
);

-- A stocktake: one location's stock counted over as long as it takes, then
-- applied in one go. Counts are saved as they are entered (stocktake_lines
-- below), so a refresh or an expired login loses nothing and several people
-- can count the same location. A location has at most one open stocktake at a
-- time (the partial unique index below): two drafts would count the same items
-- independently and whichever was confirmed second would silently overwrite
-- the first; people splitting a location count into the same draft instead.
--
-- Confirmed and abandoned stocktakes are kept as the record of the count.
-- `sheet_items`, `counted_lines` and `adjusted_lines` are filled at confirm,
-- so a closed stocktake's progress no longer moves as the catalog changes.
CREATE TABLE stocktakes (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    branch_id UUID NOT NULL REFERENCES branch(id),
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'confirmed', 'abandoned')),
    note TEXT CHECK (length(note) <= 1000),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_by_id TEXT,
    started_by_name TEXT,
    closed_at TIMESTAMPTZ,
    closed_by_id TEXT,
    closed_by_name TEXT,
    sheet_items INTEGER,
    counted_lines INTEGER,
    adjusted_lines INTEGER,
    CHECK ((status = 'open') = (closed_at IS NULL)),
    CHECK ((status = 'confirmed') = (counted_lines IS NOT NULL))
);

-- One line per counted item: recounting replaces the line. `counted_at` is
-- `clock_timestamp()`, the same clock as stock_movements.created_at, taken
-- while the stock row is share-locked — so every movement of that item at
-- that location is unambiguously before or after the count. Confirm sets the
-- quantity to `counted_quantity` plus the movements after `counted_at`, which
-- is what lets a count taken days earlier still be applied correctly.
-- `system_quantity` is what the system held when the item was counted, for
-- the variance staff see. `movements_after` and `adjustment` record what
-- confirm did (NULL until then; `adjustment` 0 means the count matched).
CREATE TABLE stocktake_lines (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    stocktake_id UUID NOT NULL REFERENCES stocktakes(id),
    material_id UUID REFERENCES materials(id),
    product_id UUID REFERENCES products(id),
    counted_quantity NUMERIC(10, 2) NOT NULL CHECK (counted_quantity >= 0),
    system_quantity NUMERIC(10, 2) NOT NULL,
    counted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    counted_by_id TEXT,
    counted_by_name TEXT,
    movements_after NUMERIC(10, 2),
    adjustment NUMERIC(10, 2),
    CHECK ((material_id IS NULL) <> (product_id IS NULL)),
    CHECK ((movements_after IS NULL) = (adjustment IS NULL)),
    UNIQUE (stocktake_id, material_id),
    UNIQUE (stocktake_id, product_id)
);

-- Every save or clear of an item's count on a stocktake takes the next
-- value of one sequence, kept here per item (a clear deletes the line, so the
-- version can't live on it). Saves and clears of one item are serialised
-- (an advisory lock on the pair), so versions follow commit order: the sheet
-- returns each item's version, and a client tells a stale read (older than
-- its own latest save), its own save, and someone else's later save or clear
-- apart by comparing versions — no clocks involved.
CREATE SEQUENCE stocktake_item_version_seq;

CREATE TABLE stocktake_item_versions (
    stocktake_id UUID NOT NULL REFERENCES stocktakes(id),
    material_id UUID REFERENCES materials(id),
    product_id UUID REFERENCES products(id),
    version BIGINT NOT NULL,
    CHECK ((material_id IS NULL) <> (product_id IS NULL)),
    UNIQUE (stocktake_id, material_id),
    UNIQUE (stocktake_id, product_id)
);

-- The stock ledger: an append-only history of every change to
-- material_stock/product_stock quantities. It is written by a trigger on the
-- two stock tables (0003_readiness_and_revisions.sql) rather than by each code
-- path, so no write can skip it. The application attributes a change by
-- setting the transaction-local `fabric_sync.stock_context` to a JSON object
-- (reason, references, actor, note) before the statement — see
-- `backend/src/stock_ledger.rs`. A change made without that context is still
-- recorded, as reason `other`, so an unattributed write shows up.
--
-- One table for both stock kinds: the history page lists materials and
-- products together, sorted by time, and every reference/actor column is the
-- same for both. Exactly one of material_id/product_id is set.
--
-- invoice_item_id and order_id carry no foreign key on purpose: an invoice
-- edit deletes and rebuilds its lines, and the movements that consumed the old
-- lines must survive that. invoice_id is stable and keeps its key.
CREATE TABLE stock_movements (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    material_id UUID REFERENCES materials(id),
    product_id UUID REFERENCES products(id),
    branch_id UUID NOT NULL REFERENCES branch(id),
    quantity_change NUMERIC(10, 2) NOT NULL CHECK (quantity_change <> 0),
    balance NUMERIC(10, 2) NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN (
        'opening', 'receipt', 'sale', 'sale_edit', 'return', 'cancellation',
        'transfer_out', 'transfer_in', 'adjustment', 'stocktake', 'other'
    )),
    invoice_id UUID REFERENCES invoices(id),
    invoice_item_id UUID,
    order_id UUID,
    return_line_id UUID REFERENCES invoice_return_lines(id),
    -- Both legs of a transfer share one id; there is no transfers table.
    transfer_id UUID,
    -- Set on reason 'stocktake': the confirmed stocktake that wrote it.
    stocktake_id UUID REFERENCES stocktakes(id),
    actor_id TEXT,
    actor_name TEXT,
    note TEXT,
    -- When the change happened, not when its transaction started: two
    -- overlapping writes to one stock row then sort in the order they
    -- actually changed it, so each balance follows the one before.
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK ((material_id IS NULL) <> (product_id IS NULL))
);

CREATE TABLE invoice_refunds (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    request_id UUID NOT NULL,
    request_hash BYTEA NOT NULL CHECK (octet_length(request_hash) = 32),
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
    payment_type TEXT NOT NULL CHECK (payment_type IN ('benefit', 'cash', 'card', 'gift_card')),
    gift_card_id UUID REFERENCES gift_cards(id),
    CHECK ((payment_type = 'gift_card') = (gift_card_id IS NOT NULL)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by TEXT NOT NULL,
    adjustment_id UUID REFERENCES invoice_returns(id),
    UNIQUE (invoice_id, request_id)
);

-- A single definition is shared by invoice lists, order balances, payment
-- validation and refund limits. Keep NUMERIC arithmetic until the API boundary.
CREATE VIEW invoice_balances AS
SELECT base.*,
    GREATEST(net_total - net_gift_card_redeemed - net_amount_paid, 0) AS balance_due,
    GREATEST(net_gift_card_redeemed + net_amount_paid - net_total, 0) AS refund_due,
    CASE
        WHEN net_total <= net_gift_card_redeemed + net_amount_paid THEN 'paid'
        WHEN net_gift_card_redeemed + net_amount_paid = 0 THEN 'unpaid'
        ELSE 'partial'
    END AS payment_status
FROM (
    SELECT i.id AS invoice_id,
        COALESCE(p.paid, 0) AS amount_paid,
        COALESCE(c.credited, 0) AS amount_credited,
        COALESCE(r.cash_refunded, 0) AS cash_refunded,
        COALESCE(r.gift_card_refunded, 0) AS gift_card_refunded,
        i.total_price - COALESCE(c.credited, 0) AS net_total,
        COALESCE(p.paid, 0) - COALESCE(r.cash_refunded, 0) AS net_amount_paid,
        i.gift_card_redeemed - COALESCE(r.gift_card_refunded, 0) AS net_gift_card_redeemed
    FROM invoices i
    LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM invoice_payments GROUP BY invoice_id) p ON p.invoice_id = i.id
    LEFT JOIN (SELECT invoice_id, SUM(amount) AS credited FROM invoice_returns GROUP BY invoice_id) c ON c.invoice_id = i.id
    LEFT JOIN (
        SELECT invoice_id,
            COALESCE(SUM(amount) FILTER (WHERE payment_type <> 'gift_card'), 0) AS cash_refunded,
            COALESCE(SUM(amount) FILTER (WHERE payment_type = 'gift_card'), 0) AS gift_card_refunded
        FROM invoice_refunds GROUP BY invoice_id
    ) r ON r.invoice_id = i.id
) base;

CREATE TABLE order_cancellations (
    order_id UUID PRIMARY KEY REFERENCES orders(id),
    adjustment_id UUID NOT NULL UNIQUE REFERENCES invoice_returns(id),
    retained_charge NUMERIC(10, 2) NOT NULL CHECK (retained_charge >= 0),
    restored_material_quantity NUMERIC(10, 2) NOT NULL CHECK (restored_material_quantity >= 0),
    stock_branch_id UUID REFERENCES branch(id),
    work_charge_confirmed BOOLEAN NOT NULL,
    unused_material_confirmed BOOLEAN NOT NULL,
    CHECK (restored_material_quantity = 0 OR (stock_branch_id IS NOT NULL AND unused_material_confirmed))
);

-- Collection timestamps and production checklists remain historical facts.
-- The outcome is a separate, derived dimension used to close operational work.
CREATE VIEW order_outcomes AS
SELECT o.id AS order_id,
    CASE WHEN r.kind = 'cancellation' THEN 'cancelled'
         WHEN r.id IS NOT NULL THEN 'returned' ELSE 'active' END AS outcome,
    r.id AS adjustment_id, r.reason, r.created_at AS closed_at, r.created_by AS closed_by,
    l.amount AS credited_amount,
    COALESCE(c.retained_charge, 0) AS retained_charge,
    COALESCE(c.restored_material_quantity, 0) AS restored_material_quantity
FROM orders o
LEFT JOIN invoice_return_lines l ON l.order_id = o.id
LEFT JOIN invoice_returns r ON r.id = l.return_id
LEFT JOIN order_cancellations c ON c.order_id = o.id;

-- What each repair is for, whichever kind of garment it is, so the repairs
-- list, the workshop slip and the notifications read it one way.
-- `sale_invoice_id` is the sale the garment came from. `pickup_invoice_id` is
-- the invoice its ready notice belongs to: the sale for a tailored order, and
-- the repair's own invoice for a premade product, whose sale may name neither
-- a customer nor a collection branch. A product cannot be returned while it is
-- being repaired, so only an order's repair can have a closed garment.
CREATE VIEW repair_garments AS
SELECT r.id AS repair_id,
    COALESCE(o.invoice_id, sold.invoice_id) AS sale_invoice_id,
    COALESCE(o.invoice_id, r.invoice_id) AS pickup_invoice_id,
    COALESCE(m.customer_id, bill.customer_id) AS customer_id,
    o.measurement_id,
    o.order_number,
    CASE WHEN o.id IS NOT NULL
        THEN COALESCE(mat.name, o.customer_material_description, 'Unknown material')
        ELSE sold.description END AS garment,
    CASE WHEN o.id IS NOT NULL THEN 'ORD-' || o.order_number
        ELSE 'REP-' || bill.invoice_number END AS reference,
    COALESCE(oc.outcome, 'active') AS outcome
FROM order_repairs r
JOIN invoices bill ON bill.id = r.invoice_id
LEFT JOIN orders o ON o.id = r.order_id
LEFT JOIN order_outcomes oc ON oc.order_id = o.id
LEFT JOIN measurements m ON m.id = o.measurement_id
LEFT JOIN materials mat ON mat.id = o.material_id
LEFT JOIN invoice_items sold ON sold.id = r.product_item_id;

-- Tender and previously taxed value are different: uninvoiced credit settles
-- the customer's balance while VAT remains due on the supplied goods/services.
-- Derive prepaid value from the issued tax snapshot so reprints are stable.
CREATE VIEW invoice_voucher_accounting AS
SELECT i.id AS invoice_id,
       COALESCE(cards.amount, 0)::numeric(10,2) AS gift_card_sales,
       (i.total_price - i.taxable_amount - i.vat_amount)::numeric(10,2) AS prepaid_amount,
       CASE WHEN i.gift_card_redeemed > 0
                  AND i.gift_card_redeemed = i.total_price
                  AND i.taxable_amount = 0 AND i.vat_amount = 0
            THEN 'redemption_receipt' ELSE 'tax_invoice' END AS document_kind,
       ROUND(GREATEST(balance.net_total - COALESCE(cards.amount, 0), 0)
             / (1 + i.vat_rate), 2) AS sales_amount
FROM invoices i
JOIN invoice_balances balance ON balance.invoice_id = i.id
LEFT JOIN LATERAL (
    SELECT SUM(line_total) AS amount FROM invoice_items
    WHERE invoice_id = i.id AND kind = 'gift_card'
) cards ON true;
