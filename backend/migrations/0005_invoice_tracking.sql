-- Customer order tracking: a public link per invoice, and the production stage
-- from which a customer sees an order as "Stitching".

-- One unguessable link per invoice, created the first time an invoice message
-- is prepared and reused by every resend. The token is the only credential the
-- public tracking page accepts, so it is 64 random hex characters (two v4
-- UUIDs, about 244 random bits) rather than anything derived from the invoice.
CREATE TABLE invoice_tracking_links (
    invoice_id UUID PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE DEFAULT (
        replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The stage catalog is staff-edited (renamed, reordered, retired), so the
-- tracking page cannot recognise the stitching stage by name or position.
-- Staff flag it instead; at most one stage carries the flag.
ALTER TABLE order_stages ADD COLUMN customer_milestone BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX order_stages_one_customer_milestone
    ON order_stages ((TRUE)) WHERE customer_milestone;

-- Existing databases: flag the standard stitching stage once. Staff can move or
-- clear the flag afterwards; the reference seed never re-applies it.
UPDATE order_stages SET customer_milestone = TRUE WHERE lower(name) = 'stitching';
