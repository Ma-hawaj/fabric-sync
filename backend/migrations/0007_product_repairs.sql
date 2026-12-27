-- Repairs of premade products.
--
-- What is repaired is either a tailored garment (`order_id`) or a premade
-- product the customer bought (`product_item_id`, its line on the sale), which
-- often needs altering to fit. Every existing repair is of an order, so no rows
-- change. An invoice edit deletes and rebuilds the sale's lines before pointing
-- the repair at the rebuilt one, so that reference is only checked at commit.
ALTER TABLE order_repairs
    ALTER COLUMN order_id DROP NOT NULL,
    ADD COLUMN product_item_id UUID REFERENCES invoice_items(id) DEFERRABLE INITIALLY DEFERRED,
    ADD CONSTRAINT order_repairs_one_garment CHECK (num_nonnulls(order_id, product_item_id) = 1);

CREATE INDEX order_repairs_product_item_idx
    ON order_repairs (product_item_id) WHERE product_item_id IS NOT NULL;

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

-- Replaces the version in 0003: a product's repair has no order to find the
-- invoice through.
CREATE OR REPLACE FUNCTION lock_order_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE order_key UUID; invoice_key UUID;
BEGIN
    IF TG_TABLE_NAME = 'orders' THEN
        IF TG_OP = 'DELETE' THEN invoice_key := OLD.invoice_id;
        ELSE invoice_key := NEW.invoice_id; END IF;
    ELSE
        IF TG_OP = 'DELETE' THEN order_key := OLD.order_id;
        ELSE order_key := NEW.order_id; END IF;
        IF order_key IS NOT NULL THEN
            SELECT invoice_id INTO invoice_key FROM orders WHERE id = order_key;
        -- A premade product's repair: its pickup notice belongs to the
        -- repair's own invoice (see repair_garments).
        ELSIF TG_OP = 'DELETE' THEN invoice_key := OLD.invoice_id;
        ELSE invoice_key := NEW.invoice_id; END IF;
    END IF;
    PERFORM 1 FROM invoices WHERE id = invoice_key FOR UPDATE;
    IF pg_trigger_depth() = 1 THEN
        UPDATE invoices SET notification_revision = notification_revision + 1 WHERE id = invoice_key;
    END IF;
    IF TG_TABLE_NAME = 'orders' AND TG_OP = 'UPDATE' THEN
        IF NEW.production_branch_id IS DISTINCT FROM OLD.production_branch_id AND OLD.status = 'ready' THEN
            NEW.status := 'pending'; NEW.ready_at := NULL; NEW.ready_by := NULL;
            NEW.ready_location_id := NULL; NEW.readiness_version := OLD.readiness_version + 1;
        END IF;
    ELSIF TG_TABLE_NAME = 'order_stage_progress' THEN
        UPDATE orders SET status = 'pending', ready_at = NULL, ready_by = NULL,
            ready_location_id = NULL, readiness_version = readiness_version + 1
        WHERE id = order_key AND status = 'ready';
    ELSIF TG_TABLE_NAME = 'order_repairs' THEN
        IF TG_OP <> 'DELETE' AND NEW.status IN ('open', 'in_progress') THEN
            UPDATE orders SET status = 'pending', ready_at = NULL, ready_by = NULL,
                ready_location_id = NULL, readiness_version = readiness_version + 1
            WHERE id = order_key AND status = 'ready';
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
