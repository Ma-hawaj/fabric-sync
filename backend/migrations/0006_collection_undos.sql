-- Manager reversals of a collection recorded by mistake. Undoing clears
-- orders.collected_at, so this keeps when the order had been marked collected
-- alongside who reversed it and why; the invoice history reads both from here.
CREATE TABLE order_collection_undos (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    -- No foreign key: an invoice edit rebuilds its orders under new ids. The
    -- order number is what survives a rebuild, so it is copied here.
    order_id UUID NOT NULL,
    order_number BIGINT NOT NULL,
    -- NULL for an imported order collected at an unknown time.
    collected_at TIMESTAMPTZ,
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    actor TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX order_collection_undos_invoice_idx
    ON order_collection_undos (invoice_id, occurred_at);
