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
    CHECK ((action = 'removed') = (amount_after IS NULL))
);

CREATE INDEX invoice_payment_corrections_invoice_idx
    ON invoice_payment_corrections (invoice_id, occurred_at);
CREATE INDEX invoice_payment_corrections_request_idx
    ON invoice_payment_corrections (invoice_id, request_id)
    WHERE request_id IS NOT NULL;
