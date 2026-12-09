-- Stock movement ledger, reorder levels and stocktakes.
--
-- material_stock and product_stock keep holding the current quantity; this
-- migration adds an append-only history of every change to it.
--
-- The ledger is written by a trigger on the two stock tables rather than by
-- each code path, so no write can skip it — an invoice edit, a returns restock,
-- a seed script or a psql session all leave a row. The application attributes
-- a change by setting the transaction-local `fabric_sync.stock_context` to a
-- JSON object (reason, references, actor, note) before the statement — see
-- `backend/src/stock_ledger.rs`. A change made without that context is still
-- recorded, as reason `other`, so an unattributed write shows up rather than
-- vanishing.

-- A stocktake is the header a batch of counted lines hangs off: where it was
-- counted, by whom, and why.
CREATE TABLE stocktakes (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    branch_id UUID NOT NULL REFERENCES branch(id),
    note TEXT,
    -- Lines counted, and how many of them differed from the system quantity
    -- (each of those wrote one `stocktake` movement).
    counted_lines INTEGER NOT NULL CHECK (counted_lines > 0),
    adjusted_lines INTEGER NOT NULL CHECK (adjusted_lines BETWEEN 0 AND counted_lines),
    actor_id TEXT,
    actor_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
    stocktake_id UUID REFERENCES stocktakes(id),
    actor_id TEXT,
    actor_name TEXT,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((material_id IS NULL) <> (product_id IS NULL))
);

CREATE INDEX stock_movements_material_idx
    ON stock_movements (material_id, branch_id, created_at) WHERE material_id IS NOT NULL;
CREATE INDEX stock_movements_product_idx
    ON stock_movements (product_id, branch_id, created_at) WHERE product_id IS NOT NULL;
CREATE INDEX stock_movements_created_idx ON stock_movements (created_at DESC, id DESC);
CREATE INDEX stock_movements_invoice_idx ON stock_movements (invoice_id) WHERE invoice_id IS NOT NULL;

CREATE FUNCTION stock_movements_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'stock_movements is append-only';
END;
$$;

CREATE TRIGGER stock_movements_append_only
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION stock_movements_append_only();

CREATE FUNCTION record_stock_movement() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ctx JSONB := NULLIF(current_setting('fabric_sync.stock_context', true), '')::jsonb;
    stock_row JSONB;
    change NUMERIC;
    movement_reason TEXT;
BEGIN
    IF TG_OP = 'DELETE' THEN
        stock_row := to_jsonb(OLD);
        change := -OLD.quantity;
    ELSIF TG_OP = 'INSERT' THEN
        stock_row := to_jsonb(NEW);
        change := NEW.quantity;
    ELSE
        stock_row := to_jsonb(NEW);
        change := NEW.quantity - OLD.quantity;
    END IF;

    IF change = 0 THEN
        RETURN NULL;
    END IF;

    movement_reason := COALESCE(ctx->>'reason', 'other');
    -- Both legs of a transfer are written under one context; the sign tells
    -- which leg this is.
    IF movement_reason = 'transfer' THEN
        movement_reason := CASE WHEN change < 0 THEN 'transfer_out' ELSE 'transfer_in' END;
    END IF;

    INSERT INTO stock_movements (
        material_id, product_id, branch_id, quantity_change, balance, reason,
        invoice_id, invoice_item_id, order_id, return_line_id, transfer_id, stocktake_id,
        actor_id, actor_name, note
    ) VALUES (
        (stock_row->>'material_id')::uuid,
        (stock_row->>'product_id')::uuid,
        (stock_row->>'branch_id')::uuid,
        change,
        CASE WHEN TG_OP = 'DELETE' THEN 0 ELSE NEW.quantity END,
        movement_reason,
        (ctx->>'invoice_id')::uuid,
        (ctx->>'invoice_item_id')::uuid,
        (ctx->>'order_id')::uuid,
        (ctx->>'return_line_id')::uuid,
        (ctx->>'transfer_id')::uuid,
        (ctx->>'stocktake_id')::uuid,
        ctx->>'actor_id',
        ctx->>'actor_name',
        ctx->>'note'
    );
    RETURN NULL;
END;
$$;

CREATE TRIGGER material_stock_movement
    AFTER INSERT OR DELETE OR UPDATE OF quantity ON material_stock
    FOR EACH ROW EXECUTE FUNCTION record_stock_movement();

CREATE TRIGGER product_stock_movement
    AFTER INSERT OR DELETE OR UPDATE OF quantity ON product_stock
    FOR EACH ROW EXECUTE FUNCTION record_stock_movement();

-- Opening balances, so the ledger sums to the current quantity of every row.
INSERT INTO stock_movements (material_id, branch_id, quantity_change, balance, reason, note)
SELECT material_id, branch_id, quantity, quantity, 'opening', 'Balance when the stock ledger started'
FROM material_stock
WHERE quantity <> 0;

INSERT INTO stock_movements (product_id, branch_id, quantity_change, balance, reason, note)
SELECT product_id, branch_id, quantity, quantity, 'opening', 'Balance when the stock ledger started'
FROM product_stock
WHERE quantity <> 0;

-- Reorder levels are per item *and* location: each stock row already is that
-- pair, and a busy branch and a back-room store need different levels for the
-- same fabric. NULL means no level (never low). A row is low when its
-- quantity is at or below its level.
ALTER TABLE material_stock ADD COLUMN reorder_level NUMERIC(10, 2) CHECK (reorder_level >= 0);
ALTER TABLE product_stock ADD COLUMN reorder_level NUMERIC(10, 2) CHECK (reorder_level >= 0);
