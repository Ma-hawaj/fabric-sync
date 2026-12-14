-- Baseline reference data, loaded after migrations by src/seed.rs.
--
-- This is application bootstrap data rather than schema: migrations stay safe
-- to replay, while every environment still starts with a usable checklist.
-- Staff edits are preserved because only missing rows are inserted.

-- The stitching stage is the customer tracking page's "Stitching" milestone.
-- A bare ON CONFLICT also covers the one-milestone index, so a database whose
-- staff flagged another stage keeps that choice.
INSERT INTO order_stages (name, sort_order, requires_delivery, customer_milestone) VALUES
    ('order cutting', 1, FALSE, FALSE),
    ('cutting', 2, FALSE, FALSE),
    ('stitching', 3, FALSE, TRUE),
    ('finishing', 4, FALSE, FALSE),
    ('ironing', 5, FALSE, FALSE),
    ('checking', 6, FALSE, FALSE)
ON CONFLICT DO NOTHING;
