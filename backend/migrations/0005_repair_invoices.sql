-- Repair invoices: repairs always create a separate invoice at creation time.
-- The repair charge is stored as an invoice line of kind 'repair'; repair
-- handover payment is recorded via the normal invoice payment ledger, so the
-- money columns on order_repairs are removed (received_at kept for audit).

ALTER TABLE invoices
    ADD COLUMN kind TEXT NOT NULL DEFAULT 'sale'
        CHECK (kind IN ('sale', 'repair'));

-- Allow repair invoice lines (taxable service/repair charge).
ALTER TABLE invoice_items
    DROP CONSTRAINT IF EXISTS invoice_items_kind_check;
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'invoice_items'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%kind%'
    LOOP
        EXECUTE format('ALTER TABLE invoice_items DROP CONSTRAINT %I', r.conname);
    END LOOP;
END $$;
ALTER TABLE invoice_items
    ADD CONSTRAINT invoice_items_kind_check
        CHECK (
            (kind = 'product' AND product_id IS NOT NULL AND gift_card_id IS NULL AND material_id IS NULL)
            OR (kind = 'gift_card' AND gift_card_id IS NOT NULL AND product_id IS NULL AND material_id IS NULL)
            OR (kind = 'material' AND material_id IS NOT NULL AND product_id IS NULL
                AND gift_card_id IS NULL AND branch_id IS NOT NULL AND unit IS NOT NULL
                AND quantity > 0 AND unit_price >= 0)
            OR (kind = 'repair' AND product_id IS NULL AND gift_card_id IS NULL AND material_id IS NULL
                AND branch_id IS NULL)
        );

-- Link each repair to its own invoice (created at repair creation).
ALTER TABLE order_repairs
    ADD COLUMN invoice_id UUID REFERENCES invoices(id) ON DELETE RESTRICT;

CREATE INDEX order_repairs_invoice_id_idx ON order_repairs (invoice_id);

-- Handover money now lives in invoice_payments; drop repair-row money fields.
ALTER TABLE order_repairs
    DROP COLUMN IF EXISTS received_amount,
    DROP COLUMN IF EXISTS received_payment_type;
