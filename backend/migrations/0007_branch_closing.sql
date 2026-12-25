-- Branch closing: opening cash, paid expenses, and one closing count per
-- branch and business day, plus the branch every payment and refund was
-- handled at.

-- Money belongs to the drawer it went through, which need not be the branch
-- that issued the invoice: a customer can pay at whichever branch they visit.
ALTER TABLE invoice_payments ADD COLUMN branch_id UUID REFERENCES branch(id);
ALTER TABLE invoice_refunds ADD COLUMN branch_id UUID REFERENCES branch(id);

-- Until now nothing recorded it, so existing rows take the invoice's branch.
-- The notification trigger is paused meanwhile: it would treat the backfill as
-- new money on every invoice and invalidate all prepared messages.
ALTER TABLE invoice_payments DISABLE TRIGGER payments_notification_revision;
UPDATE invoice_payments p SET branch_id = COALESCE(i.issuing_branch_id, i.branch_id)
FROM invoices i WHERE i.id = p.invoice_id;
ALTER TABLE invoice_payments ENABLE TRIGGER payments_notification_revision;
UPDATE invoice_refunds r SET branch_id = COALESCE(i.issuing_branch_id, i.branch_id)
FROM invoices i WHERE i.id = r.invoice_id;

-- A write that names no branch (an import, an older client) gets the
-- invoice's, so money is never left out of every branch's report.
CREATE FUNCTION fill_money_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.branch_id IS NULL THEN
        SELECT COALESCE(i.issuing_branch_id, i.branch_id) INTO NEW.branch_id
        FROM invoices i WHERE i.id = NEW.invoice_id;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_payments_branch BEFORE INSERT ON invoice_payments
    FOR EACH ROW EXECUTE FUNCTION fill_money_branch();
CREATE TRIGGER invoice_refunds_branch BEFORE INSERT ON invoice_refunds
    FOR EACH ROW EXECUTE FUNCTION fill_money_branch();

CREATE INDEX invoice_payments_branch_idx ON invoice_payments (branch_id, paid_at);
CREATE INDEX invoice_refunds_branch_idx ON invoice_refunds (branch_id, created_at);

-- A manager can also correct where a payment was taken.
ALTER TABLE invoice_payment_corrections
    ADD COLUMN branch_id_before UUID REFERENCES branch(id),
    ADD COLUMN branch_id_after UUID REFERENCES branch(id);

-- Off by default: a branch sells without an opening unless a manager asks for
-- one. A closed day refuses new sales and payments either way.
ALTER TABLE branch ADD COLUMN require_opening BOOLEAN NOT NULL DEFAULT false;

-- Append-only: a correction is a new row that supersedes the previous one.
CREATE TABLE branch_cash_openings (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    branch_id UUID NOT NULL REFERENCES branch(id),
    business_date DATE NOT NULL,
    amount NUMERIC(13, 3) NOT NULL CHECK (amount >= 0),
    notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
    supersedes_id UUID UNIQUE REFERENCES branch_cash_openings(id),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    recorded_by TEXT NOT NULL
);
CREATE UNIQUE INDEX branch_cash_openings_one_original
    ON branch_cash_openings (branch_id, business_date) WHERE supersedes_id IS NULL;
CREATE INDEX branch_cash_openings_day_idx ON branch_cash_openings (branch_id, business_date);

-- A mistaken expense is voided, never edited or deleted.
CREATE TABLE branch_expenses (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    branch_id UUID NOT NULL REFERENCES branch(id),
    business_date DATE NOT NULL,
    amount NUMERIC(13, 3) NOT NULL CHECK (amount > 0),
    payment_type TEXT NOT NULL CHECK (payment_type IN ('cash', 'benefit', 'card')),
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    paid_to TEXT NOT NULL DEFAULT '' CHECK (length(paid_to) <= 200),
    reference TEXT NOT NULL DEFAULT '' CHECK (length(reference) <= 200),
    -- Makes a retried save return the first row instead of paying out twice.
    request_id UUID NOT NULL UNIQUE,
    request_hash BYTEA NOT NULL CHECK (octet_length(request_hash) = 32),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    recorded_by TEXT NOT NULL,
    voided_at TIMESTAMPTZ,
    voided_by TEXT,
    void_reason TEXT CHECK (length(btrim(void_reason)) BETWEEN 1 AND 1000),
    CHECK ((voided_at IS NULL) = (voided_by IS NULL)
       AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX branch_expenses_day_idx ON branch_expenses (branch_id, business_date);

-- The count, its comparison and the figures it was compared with, frozen at
-- closing. Reopening keeps the row, so an earlier count is never lost.
CREATE TABLE branch_day_closures (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    branch_id UUID NOT NULL REFERENCES branch(id),
    business_date DATE NOT NULL,
    -- What stayed in the drawer: the next opening is checked against it.
    counted_cash NUMERIC(13, 3) NOT NULL CHECK (counted_cash >= 0),
    counts JSONB NOT NULL,
    comparison JSONB NOT NULL,
    figures JSONB NOT NULL,
    -- Closed on a later business day than the one it covers.
    late BOOLEAN NOT NULL,
    closed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    closed_by TEXT NOT NULL,
    reopened_at TIMESTAMPTZ,
    reopened_by TEXT,
    reopen_reason TEXT CHECK (length(btrim(reopen_reason)) BETWEEN 1 AND 1000),
    CHECK ((reopened_at IS NULL) = (reopened_by IS NULL)
       AND (reopened_at IS NULL) = (reopen_reason IS NULL))
);
CREATE UNIQUE INDEX branch_day_closures_one_current
    ON branch_day_closures (branch_id, business_date) WHERE reopened_at IS NULL;
CREATE INDEX branch_day_closures_day_idx ON branch_day_closures (branch_id, business_date);
