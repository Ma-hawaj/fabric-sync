-- Development seed data. Loaded by src/seed.rs when SEED_DEV_DATA=true, and
-- only into a database with no customers yet — see the guard there.
--
-- Ids are written out rather than left to uuidv7() so rows can reference each
-- other readably. They are shaped like real v7 values (version nibble 7,
-- variant 8) with the 48-bit timestamp prefix ascending per block, so
-- `ORDER BY id DESC` and the short-id display behave the way they do in
-- production. Block layout, in the order the tables are filled:
--
--   0001 branch          0006 product_stock    000b gift_card_redemptions
--   0002 customers       0007 measurements     000c invoice_items
--   0003 materials       0008 invoices         000d order_repairs
--   0004 material_stock  0009 orders           000e order_stage_progress
--   0005 products        000a gift_cards       000f packages
--   0010 material_families
--
-- order_stages is not seeded here: the six stages ship in reference_data.sql
-- so every environment has them, dev or not. Everything below that needs a
-- stage looks it up by name.

-- Demo branches explicitly configure their capabilities and include a retired
-- location for the status filter and pickers to exclude.
INSERT INTO branch (id, name, receives_orders, holds_stock, produces_orders, is_active) VALUES
    ('019a0000-0001-7000-8000-000000000001', 'Riyadh Main Branch', TRUE,  TRUE,  TRUE, TRUE),
    ('019a0000-0001-7000-8000-000000000002', 'Jeddah Branch',      TRUE,  FALSE, FALSE, TRUE),
    ('019a0000-0001-7000-8000-000000000003', 'Central Workshop',   FALSE, TRUE,  TRUE, TRUE),
    ('019a0000-0001-7000-8000-000000000004', 'Dammam Branch',      TRUE,  TRUE,  FALSE, FALSE);

INSERT INTO customers (id, name, mobile_no) VALUES
    ('019a0000-0002-7000-8000-000000000001', 'Abdullah Al-Otaibi', '0501234567'),
    ('019a0000-0002-7000-8000-000000000002', 'Faisal Al-Harbi',    '0552345678'),
    ('019a0000-0002-7000-8000-000000000003', 'Mohammed Al-Qahtani','0533456789'),
    ('019a0000-0002-7000-8000-000000000004', 'Saleh Al-Dossari',   '0564567890'),
    ('019a0000-0002-7000-8000-000000000005', 'Yousef Al-Shammari', '0595678901'),
    ('019a0000-0002-7000-8000-000000000006', 'Khalid Al-Zahrani',  '0506789012');

INSERT INTO materials (id, name, sku, unit) VALUES
    ('019a0000-0003-7000-8000-000000000001', 'Japanese Cotton',    'JC-100', 'meters'),
    ('019a0000-0003-7000-8000-000000000002', 'Swiss Voile',        'SV-200', 'meters'),
    ('019a0000-0003-7000-8000-000000000003', 'Egyptian Poplin',    'EP-300', 'meters'),
    ('019a0000-0003-7000-8000-000000000004', 'Italian Linen',      'IL-400', 'meters'),
    ('019a0000-0003-7000-8000-000000000005', 'Korean Polyester',   'KP-500', 'meters'),
    ('019a0000-0003-7000-8000-000000000006', 'Premium Wool Blend', 'WB-600', 'meters');

-- Example garment prices; quantity selects a tier rather than multiplying it.
UPDATE materials SET junior_price = 20, normal_price = 30, large_price = 40
WHERE id IN (
    '019a0000-0003-7000-8000-000000000001', '019a0000-0003-7000-8000-000000000002',
    '019a0000-0003-7000-8000-000000000003', '019a0000-0003-7000-8000-000000000004',
    '019a0000-0003-7000-8000-000000000005', '019a0000-0003-7000-8000-000000000006'
);

-- A fabric family: three colours of one fabric sharing the family price, one
-- of them (the heavier weave) carrying its own price as an override.
INSERT INTO material_families (id, name, junior_price, normal_price, large_price) VALUES
    ('019a0000-0010-7000-8000-000000000001', 'Zabrjad', 14, 20, 22);

INSERT INTO materials (id, name, sku, unit, family_id, junior_price, normal_price, large_price) VALUES
    ('019a0000-0003-7000-8000-000000000101', 'Zabrjad 1', 'GS160-1', 'meters', '019a0000-0010-7000-8000-000000000001', NULL, NULL, NULL),
    ('019a0000-0003-7000-8000-000000000102', 'Zabrjad 2', 'GS160-2', 'meters', '019a0000-0010-7000-8000-000000000001', NULL, NULL, NULL),
    ('019a0000-0003-7000-8000-000000000103', 'Zabrjad 3', 'GS160-3', 'meters', '019a0000-0010-7000-8000-000000000001', 18, 25, 27);

-- The stock ledger trigger records every row below; attribute them as opening
-- balances. raw_sql runs the whole script as one implicit transaction, so
-- this transaction-local setting covers every stock insert that follows.
SELECT set_config('fabric_sync.stock_context', '{"reason":"opening","note":"Development seed"}', true);

INSERT INTO material_stock (id, material_id, branch_id, quantity) VALUES
    ('019a0000-0004-7000-8000-000000000101', '019a0000-0003-7000-8000-000000000101', '019a0000-0001-7000-8000-000000000001', 40.00),
    ('019a0000-0004-7000-8000-000000000102', '019a0000-0003-7000-8000-000000000102', '019a0000-0001-7000-8000-000000000001', 22.86),
    ('019a0000-0004-7000-8000-000000000103', '019a0000-0003-7000-8000-000000000103', '019a0000-0001-7000-8000-000000000001', 15.50);

-- Some materials sit at more than one location, which is the case the
-- per-material/location stock table exists for.
INSERT INTO material_stock (id, material_id, branch_id, quantity) VALUES
    ('019a0000-0004-7000-8000-000000000001', '019a0000-0003-7000-8000-000000000001', '019a0000-0001-7000-8000-000000000001', 120.00),
    ('019a0000-0004-7000-8000-000000000002', '019a0000-0003-7000-8000-000000000001', '019a0000-0001-7000-8000-000000000003',  80.00),
    ('019a0000-0004-7000-8000-000000000003', '019a0000-0003-7000-8000-000000000002', '019a0000-0001-7000-8000-000000000003',  64.50),
    ('019a0000-0004-7000-8000-000000000004', '019a0000-0003-7000-8000-000000000003', '019a0000-0001-7000-8000-000000000001',  45.00),
    ('019a0000-0004-7000-8000-000000000005', '019a0000-0003-7000-8000-000000000004', '019a0000-0001-7000-8000-000000000003',  32.25),
    ('019a0000-0004-7000-8000-000000000006', '019a0000-0003-7000-8000-000000000005', '019a0000-0001-7000-8000-000000000001', 210.00),
    ('019a0000-0004-7000-8000-000000000007', '019a0000-0003-7000-8000-000000000005', '019a0000-0001-7000-8000-000000000003',  95.00),
    ('019a0000-0004-7000-8000-000000000008', '019a0000-0003-7000-8000-000000000006', '019a0000-0001-7000-8000-000000000003',  18.00);

INSERT INTO products (id, name, sku, unit_price, is_active) VALUES
    ('019a0000-0005-7000-8000-000000000001', 'Ghutra (Classic White)', 'GH-01', 45.00,  TRUE),
    ('019a0000-0005-7000-8000-000000000002', 'Bisht (Formal Black)',   'BI-01', 850.00, TRUE),
    ('019a0000-0005-7000-8000-000000000003', 'Tailoring Care Kit',     'TK-01', 120.00, TRUE),
    ('019a0000-0005-7000-8000-000000000004', 'Seasonal Scarf',         'SC-01', 60.00,  FALSE);

-- A product sold in sizes: the family carries the price, the large size its
-- own. The Eid Package below offers "any size" of it.
INSERT INTO product_families (id, name, unit_price) VALUES
    ('019a0000-0019-7000-8000-000000000001', 'Kashmiri Shemagh', 35.00);

INSERT INTO products (id, name, sku, family_id, unit_price) VALUES
    ('019a0000-0005-7000-8000-000000000005', 'Kashmiri Shemagh S', 'KS-S', '019a0000-0019-7000-8000-000000000001', NULL),
    ('019a0000-0005-7000-8000-000000000006', 'Kashmiri Shemagh M', 'KS-M', '019a0000-0019-7000-8000-000000000001', NULL),
    ('019a0000-0005-7000-8000-000000000007', 'Kashmiri Shemagh L', 'KS-L', '019a0000-0019-7000-8000-000000000001', 40.00);

INSERT INTO product_stock (id, product_id, branch_id, quantity) VALUES
    ('019a0000-0006-7000-8000-000000000001', '019a0000-0005-7000-8000-000000000001', '019a0000-0001-7000-8000-000000000001', 40.00),
    ('019a0000-0006-7000-8000-000000000002', '019a0000-0005-7000-8000-000000000001', '019a0000-0001-7000-8000-000000000002', 25.00),
    ('019a0000-0006-7000-8000-000000000003', '019a0000-0005-7000-8000-000000000002', '019a0000-0001-7000-8000-000000000001',  6.00),
    ('019a0000-0006-7000-8000-000000000004', '019a0000-0005-7000-8000-000000000003', '019a0000-0001-7000-8000-000000000001', 15.00),
    ('019a0000-0006-7000-8000-000000000005', '019a0000-0005-7000-8000-000000000004', '019a0000-0001-7000-8000-000000000001', 12.00),
    ('019a0000-0006-7000-8000-000000000006', '019a0000-0005-7000-8000-000000000005', '019a0000-0001-7000-8000-000000000001',  8.00),
    ('019a0000-0006-7000-8000-000000000007', '019a0000-0005-7000-8000-000000000006', '019a0000-0001-7000-8000-000000000001', 14.00),
    ('019a0000-0006-7000-8000-000000000008', '019a0000-0005-7000-8000-000000000007', '019a0000-0001-7000-8000-000000000001',  6.00);

INSERT INTO packages (id, name, price, thobe_count) VALUES
    ('019a0000-000f-7000-8000-000000000001', 'Eid Package', 400.00, 1);

INSERT INTO package_products (package_id, product_id, quantity) VALUES
    ('019a0000-000f-7000-8000-000000000001', '019a0000-0005-7000-8000-000000000001', 1),
    ('019a0000-000f-7000-8000-000000000001', '019a0000-0005-7000-8000-000000000003', 1);

INSERT INTO package_products (package_id, family_id, quantity) VALUES
    ('019a0000-000f-7000-8000-000000000001', '019a0000-0019-7000-8000-000000000001', 1);

-- Customers 1 and 3 have two visits each, so the customer query's
-- json_agg(... ORDER BY measurement_date DESC) has more than one row to sort.
INSERT INTO measurements (
    id, customer_id, measurement_date,
    front_height, back_height, chest, waist, hip, shoulder, sleeve_length, neck_size,
    open_hand, chest_up, cuff_width, neck_width, armhole, fo_width,
    front_pocket_length, front_pocket_length_by_width,
    mobile_pocket_length_by_width
) VALUES
    ('019a0000-0007-7000-8000-000000000001', '019a0000-0002-7000-8000-000000000001', CURRENT_DATE - 240,
     146.00, 148.00, 108.00, 98.00, 106.00, 47.50, '62', 41.00, 26.00, 54.00, 12.00, 18.50, '24', 8.50, 16.00, '16x14', '18x12'),
    ('019a0000-0007-7000-8000-000000000002', '019a0000-0002-7000-8000-000000000001', CURRENT_DATE - 45,
     146.00, 148.00, 110.00, 100.00, 107.00, 48.00, '62', 41.50, 26.00, 55.00, 12.00, 18.50, '24.5', 8.50, 16.00, '16x14', '18x12'),
    ('019a0000-0007-7000-8000-000000000003', '019a0000-0002-7000-8000-000000000002', CURRENT_DATE - 90,
     150.00, 152.00, 112.00, 104.00, 110.00, 49.00, '63.5', 42.00, 27.00, 56.00, 12.50, 19.00, '25', 9.00, 17.00, '17x14', '18x12'),
    ('019a0000-0007-7000-8000-000000000004', '019a0000-0002-7000-8000-000000000003', CURRENT_DATE - 180,
     142.00, 144.00, 102.00, 92.00, 100.00, 46.00, '60', 39.50, 25.00, 52.00, 11.50, 17.50, '23', 8.00, 15.50, '15x13', '17x11'),
    ('019a0000-0007-7000-8000-000000000005', '019a0000-0002-7000-8000-000000000003', CURRENT_DATE - 20,
     142.00, 144.00, 103.00, 93.00, 101.00, 46.00, '60.5', 39.50, 25.00, 52.50, 11.50, 17.50, '23', 8.00, 15.50, '15x13', '17x11'),
    ('019a0000-0007-7000-8000-000000000006', '019a0000-0002-7000-8000-000000000004', CURRENT_DATE - 60,
     148.00, 150.00, 114.00, 108.00, 112.00, 50.00, '64', 43.00, 27.50, 57.00, 13.00, 19.50, '25.5', 9.50, 17.50, '17x15', '19x12'),
    ('019a0000-0007-7000-8000-000000000007', '019a0000-0002-7000-8000-000000000005', CURRENT_DATE - 30,
     144.00, 146.00, 106.00, 96.00, 104.00, 47.00, '61', 40.50, 25.50, 53.00, 12.00, 18.00, '23.5', 8.50, 16.00, '16x13', '18x11'),
    ('019a0000-0007-7000-8000-000000000008', '019a0000-0002-7000-8000-000000000006', CURRENT_DATE - 10,
     152.00, 154.00, 116.00, 110.00, 114.00, 51.00, '65', 44.00, 28.00, 58.00, 13.50, 20.00, '26', 10.00, 18.00, '18x15', '19x13');

-- One invoice per payment state, plus one of each discount unit and a
-- product-only sale that names its buyer directly (no orders to reach a
-- customer through). Line prices are VAT-inclusive (10% inside the gross),
-- so the totals below are the discounted gross, not gross-plus-tax:
-- 830 goods -> 830.00; 1420 less 100 -> 1320.00; 1200 less 10% -> 1080.00;
-- 1050 -> 1050.00; 1400 -> 1400.00; retail 90 + a 500 card -> 590.00.
INSERT INTO invoices (
    id, total_price, invoice_date, target_date, branch_id, discount, discount_unit,
    customer_id, gift_card_redeemed, vat_rate, taxable_amount, vat_amount
) VALUES
    -- 830 goods, no discount -> 830.00, nothing paid yet
    ('019a0000-0008-7000-8000-000000000001',  830.00, CURRENT_DATE - 12, CURRENT_DATE + 2,  '019a0000-0001-7000-8000-000000000001',   0.00, 'amount',  NULL, 0.00, 0.10, 754.55, 75.45),
    -- 1420 goods less a 100 discount -> 1320.00, 500 advance taken in cash
    ('019a0000-0008-7000-8000-000000000002', 1320.00, CURRENT_DATE - 10, CURRENT_DATE + 4,  '019a0000-0001-7000-8000-000000000002', 100.00, 'amount',  NULL, 0.00, 0.10, 1200.00, 120.00),
    -- 1200 goods less 10% -> 1080.00, settled: 400 advance then the balance on card
    ('019a0000-0008-7000-8000-000000000003', 1080.00, CURRENT_DATE - 30, CURRENT_DATE - 16, '019a0000-0001-7000-8000-000000000001',  10.00, 'percent', NULL, 0.00, 0.10, 981.82, 98.18),
    -- 1050 goods -> 1050.00, 300 advance on card
    ('019a0000-0008-7000-8000-000000000004', 1050.00, CURRENT_DATE - 6,  CURRENT_DATE + 8,  '019a0000-0001-7000-8000-000000000001',   0.00, 'amount',  NULL, 0.00, 0.10, 954.55, 95.45),
    -- 1400 goods -> 1400.00, part-settled with a gift card rather than a payment
    ('019a0000-0008-7000-8000-000000000005', 1400.00, CURRENT_DATE - 3,  CURRENT_DATE + 11, '019a0000-0001-7000-8000-000000000002',   0.00, 'amount',  NULL, 200.00, 0.10, 1090.91, 109.09),
    -- Retail only: 90 of goods, plus a 500 gift card sold at face value
    ('019a0000-0008-7000-8000-000000000006',  590.00, CURRENT_DATE - 1,  CURRENT_DATE + 13, '019a0000-0001-7000-8000-000000000001',   0.00, 'amount',  '019a0000-0002-7000-8000-000000000006', 0.00, 0.10, 536.36, 53.64),
    -- Paid issuance records for the other example cards: VAT is due at issue.
    ('019a0000-0008-7000-8000-000000000007',  500.00, CURRENT_DATE - 20, NULL, NULL, 0.00, 'amount', '019a0000-0002-7000-8000-000000000001', 0.00, 0.10, 454.55, 45.45),
    ('019a0000-0008-7000-8000-000000000008',  250.00, CURRENT_DATE - 15, NULL, NULL, 0.00, 'amount', '019a0000-0002-7000-8000-000000000002', 0.00, 0.10, 227.27, 22.73),
    -- Full redemption of the spent example card: receipt with no new VAT.
    ('019a0000-0008-7000-8000-000000000009',  250.00, CURRENT_DATE - 5, NULL, NULL, 0.00, 'amount', '019a0000-0002-7000-8000-000000000002', 250.00, 0.10, 0.00, 0.00);

-- Every payment lives in the ledger: advances at creation, the balance when
-- an invoice settles. Invoice 01 has none (unpaid), 02 and 04 carry one
-- advance each (partial), 03 and 06 are settled in full (paid), and 05 is
-- part-settled by gift card tender rather than a payment.
INSERT INTO invoice_payments (id, invoice_id, order_id, amount, payment_type, paid_at) VALUES
    ('019a0000-000e-7000-8000-000000000001', '019a0000-0008-7000-8000-000000000002', NULL, 500.00, 'cash',    CURRENT_DATE - 10),
    ('019a0000-000e-7000-8000-000000000002', '019a0000-0008-7000-8000-000000000003', NULL, 400.00, 'benefit', CURRENT_DATE - 30),
    ('019a0000-000e-7000-8000-000000000003', '019a0000-0008-7000-8000-000000000003', NULL, 680.00, 'card',    CURRENT_DATE - 20),
    ('019a0000-000e-7000-8000-000000000004', '019a0000-0008-7000-8000-000000000004', NULL, 300.00, 'card',    CURRENT_DATE - 6),
    ('019a0000-000e-7000-8000-000000000005', '019a0000-0008-7000-8000-000000000006', NULL, 590.00, 'cash',    CURRENT_DATE - 1),
    ('019a0000-000e-7000-8000-000000000006', '019a0000-0008-7000-8000-000000000007', NULL, 500.00, 'card',    CURRENT_DATE - 20),
    ('019a0000-000e-7000-8000-000000000007', '019a0000-0008-7000-8000-000000000008', NULL, 250.00, 'cash',    CURRENT_DATE - 15);

-- production_branch_id is Central Workshop on most orders, while orders 06
-- and 07 are produced at the branch they are collected from. Orders 11 and 12
-- have no production location assigned yet.
--
-- The six design columns hold the DESIGN CATALOG SLUGS (see the
-- `design_options` table, managed at /design-options), not free text — the
-- printed invoice looks each one up against the catalog and embeds the
-- matching illustration; a value that matches nothing prints without a
-- picture. Pick options from that table when editing this import.
INSERT INTO orders (
    id, measurement_id, material_id, material_amount, invoice_id, price,
    thobe_type, f_pocket, collar, sleeve, patti, more_details,
    status, collected_at, production_branch_id
) VALUES
    ('019a0000-0009-7000-8000-000000000001', '019a0000-0007-7000-8000-000000000002', '019a0000-0003-7000-8000-000000000001', 3.50, '019a0000-0008-7000-8000-000000000001', 450.00, 'normal',  'round',  'china',  'cuff',  'zip', 'Customer prefers a softer collar.', 'pending',  NULL,                     '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-000000000002', '019a0000-0007-7000-8000-000000000002', '019a0000-0003-7000-8000-000000000002', 3.25, '019a0000-0008-7000-8000-000000000001', 380.00, 'hezazi',  'straight-clip', 'new-shirt-collor', 'double-cuff', 'zip-show', NULL,                                'pending',  NULL,                     '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-000000000003', '019a0000-0007-7000-8000-000000000003', '019a0000-0003-7000-8000-000000000003', 4.00, '019a0000-0008-7000-8000-000000000002', 500.00, '9-mode-front-back-chepsa', 'round-clip', '1-n-1-b', 'double-cuff-thobx', 'zip-thobx-steel', NULL, 'pending',  NULL,                     '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-000000000004', '019a0000-0007-7000-8000-000000000003', '019a0000-0003-7000-8000-000000000003', 4.00, '019a0000-0008-7000-8000-000000000002', 500.00, 'upline',  'v-clip', 'normal',  'open',  'zip-street', 'Second identical thobe.', 'pending',  NULL,                     '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-000000000005', '019a0000-0007-7000-8000-000000000003', '019a0000-0003-7000-8000-000000000005', 3.75, '019a0000-0008-7000-8000-000000000002', 420.00, 's-c-f-p', 'straight', '3-n-2-t', '1', 'inside-button', NULL, 'collected', now() - interval '2 days', '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-000000000006', '019a0000-0007-7000-8000-000000000005', '019a0000-0003-7000-8000-000000000004', 4.25, '019a0000-0008-7000-8000-000000000003', 600.00, 'tatriz',  'volut', 'china',  'cuff',  'show-button', 'Linen — press on low heat.', 'collected', now() - interval '20 days', '019a0000-0001-7000-8000-000000000001'),
    ('019a0000-0009-7000-8000-000000000007', '019a0000-0007-7000-8000-000000000005', '019a0000-0003-7000-8000-000000000004', 4.25, '019a0000-0008-7000-8000-000000000003', 600.00, 'front-chepsa', 'normal', 'normal',  'double-cuff',  '3-show-button', NULL, 'collected', now() - interval '20 days', '019a0000-0001-7000-8000-000000000001'),
    ('019a0000-0009-7000-8000-000000000008', '019a0000-0007-7000-8000-000000000006', '019a0000-0003-7000-8000-000000000005', 3.00, '019a0000-0008-7000-8000-000000000004', 350.00, 'back-chepsa', 'cross-inside', 'new-shirt-collor', '5', 'down-stiching-zip', NULL, 'pending',  NULL,                     '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-000000000009', '019a0000-0007-7000-8000-000000000006', '019a0000-0003-7000-8000-000000000005', 3.00, '019a0000-0008-7000-8000-000000000004', 350.00, 'front-back-chepsa', 'cross-clip', '4-n-1-b', '6', 'no-canvas-zip', NULL, 'pending',  NULL,                     '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-00000000000a', '019a0000-0007-7000-8000-000000000006', '019a0000-0003-7000-8000-000000000001', 3.00, '019a0000-0008-7000-8000-000000000004', 350.00, '9-mode-front-chepsa', 'm', '10', '4', 'no-canvas-no-stitching-show-button', NULL, 'pending',  NULL,                     '019a0000-0001-7000-8000-000000000003'),
    ('019a0000-0009-7000-8000-00000000000b', '019a0000-0007-7000-8000-000000000007', '019a0000-0003-7000-8000-000000000006', 4.50, '019a0000-0008-7000-8000-000000000005', 700.00, 'thobx',  'round-no-canvas', '5-n-2-b', '6-thobx', 'saudi-patti-no-canvas-zip', 'Wool blend — winter order.', 'pending',  NULL,                     NULL),
    ('019a0000-0009-7000-8000-00000000000c', '019a0000-0007-7000-8000-000000000007', '019a0000-0003-7000-8000-000000000006', 4.50, '019a0000-0008-7000-8000-000000000005', 700.00, 'b-h-t-v', 'no', '7-n-2-b', '2-thobx', 'saudi-patti-no-canvas-inside-button', NULL, 'pending',  NULL,                     NULL);

INSERT INTO gift_cards (id, code, initial_amount, balance, customer_id, expires_on, is_active) VALUES
    ('019a0000-000a-7000-8000-000000000001', 'GC-7KMP-4RWT-9DXH', 500.00, 300.00, '019a0000-0002-7000-8000-000000000001', CURRENT_DATE + 300, TRUE),
    ('019a0000-000a-7000-8000-000000000002', 'GC-8BNQ-5SVX-3FYJ', 250.00,   0.00, '019a0000-0002-7000-8000-000000000002', CURRENT_DATE + 120, TRUE),
    ('019a0000-000a-7000-8000-000000000003', 'GC-6CZR-2HKT-8WPM', 500.00, 500.00, '019a0000-0002-7000-8000-000000000006', CURRENT_DATE + 365, TRUE);

INSERT INTO gift_card_redemptions (id, gift_card_id, invoice_id, amount, redeemed_at) VALUES
    ('019a0000-000b-7000-8000-000000000001', '019a0000-000a-7000-8000-000000000001', '019a0000-0008-7000-8000-000000000005', 200.00, now() - interval '3 days'),
    ('019a0000-000b-7000-8000-000000000002', '019a0000-000a-7000-8000-000000000002', '019a0000-0008-7000-8000-000000000009', 250.00, now() - interval '5 days');

INSERT INTO invoice_items (
    id, invoice_id, kind, product_id, gift_card_id, branch_id,
    description, quantity, unit_price, line_total
) VALUES
    ('019a0000-000c-7000-8000-000000000001', '019a0000-0008-7000-8000-000000000006', 'product',   '019a0000-0005-7000-8000-000000000001', NULL, '019a0000-0001-7000-8000-000000000001', 'Ghutra (Classic White)', 2.00,  45.00,  90.00),
    ('019a0000-000c-7000-8000-000000000002', '019a0000-0008-7000-8000-000000000006', 'gift_card', NULL, '019a0000-000a-7000-8000-000000000003', NULL, 'Single-purpose gift card GC-6CZR-2HKT-8WPM', 1.00, 500.00, 500.00),
    ('019a0000-000c-7000-8000-000000000003', '019a0000-0008-7000-8000-000000000007', 'gift_card', NULL, '019a0000-000a-7000-8000-000000000001', NULL, 'Single-purpose gift card GC-7KMP-4RWT-9DXH', 1.00, 500.00, 500.00),
    ('019a0000-000c-7000-8000-000000000004', '019a0000-0008-7000-8000-000000000008', 'gift_card', NULL, '019a0000-000a-7000-8000-000000000002', NULL, 'Single-purpose gift card GC-8BNQ-5SVX-3FYJ', 1.00, 250.00, 250.00),
    ('019a0000-000c-7000-8000-000000000005', '019a0000-0008-7000-8000-000000000009', 'product', '019a0000-0005-7000-8000-000000000001', NULL, '019a0000-0001-7000-8000-000000000001', 'Ghutra (Classic White)', 1.00, 250.00, 250.00);

-- Every repair is billed on its own invoice (kind 'repair'), free ones included,
-- so the customer always gets a document. Prices are VAT-inclusive, so a repair
-- invoice's total is exactly the sum of its lines. Order 06's two repairs share
-- invoice 0x21, one line each, as when a customer brings back several garments
-- in a visit. Invoice 0x23 (the chargeable repair) is
-- part-paid so the receive dialog has a balance to collect.
INSERT INTO invoices (
    id, kind, total_price, invoice_date, branch_id, issuing_branch_id, customer_id,
    vat_rate, taxable_amount, vat_amount
)
SELECT v.id, 'repair', v.total, CURRENT_DATE - v.age, i.branch_id, i.issuing_branch_id,
       m.customer_id, 0.10, round(v.total / 1.10, 2), v.total - round(v.total / 1.10, 2)
FROM (VALUES
    ('019a0000-0008-7000-8000-000000000021'::uuid, '019a0000-0009-7000-8000-000000000006'::uuid,  0.00,  4),
    ('019a0000-0008-7000-8000-000000000023'::uuid, '019a0000-0009-7000-8000-000000000007'::uuid, 35.00, 14),
    ('019a0000-0008-7000-8000-000000000024'::uuid, '019a0000-0009-7000-8000-000000000005'::uuid,  0.00,  1)
) AS v(id, order_id, total, age)
JOIN orders o ON o.id = v.order_id
JOIN invoices i ON i.id = o.invoice_id
JOIN measurements m ON m.id = o.measurement_id;

-- The alteration of a premade item is billed the same way, to its buyer.
INSERT INTO invoices (
    id, kind, total_price, invoice_date, branch_id, issuing_branch_id, customer_id,
    vat_rate, taxable_amount, vat_amount
)
SELECT '019a0000-0008-7000-8000-000000000025', 'repair', 0.00, CURRENT_DATE, branch_id, issuing_branch_id,
       customer_id, 0.10, 0.00, 0.00
FROM invoices WHERE id = '019a0000-0008-7000-8000-000000000006';

INSERT INTO invoice_items (id, invoice_id, kind, description, quantity, unit_price, line_total) VALUES
    ('019a0000-000c-7000-8000-000000000021', '019a0000-0008-7000-8000-000000000021', 'repair', 'Repair: Sleeve length needs shortening',        1.00,  0.00,  0.00),
    ('019a0000-000c-7000-8000-000000000022', '019a0000-0008-7000-8000-000000000021', 'repair', 'Repair: Collar stitching came loose',           1.00,  0.00,  0.00),
    ('019a0000-000c-7000-8000-000000000023', '019a0000-0008-7000-8000-000000000023', 'repair', 'Repair: Customer requested wider cuffs',        1.00, 35.00, 35.00),
    ('019a0000-000c-7000-8000-000000000024', '019a0000-0008-7000-8000-000000000024', 'repair', 'Repair: Reported stain, found to be pre-existing', 1.00,  0.00,  0.00),
    ('019a0000-000c-7000-8000-000000000025', '019a0000-0008-7000-8000-000000000025', 'repair', 'Repair: Shorten to fit',                        1.00,  0.00,  0.00);

INSERT INTO invoice_payments (id, invoice_id, order_id, amount, payment_type, paid_at) VALUES
    ('019a0000-000e-7000-8000-000000000021', '019a0000-0008-7000-8000-000000000023', NULL, 10.00, 'cash', CURRENT_DATE - 14);

-- One repair in each status. Order 06 carries two, which is the case the
-- per-repair history exists for: a second return does not overwrite the first.
INSERT INTO order_repairs (id, order_id, invoice_id, invoice_item_id, reason, reported_on, status, completed_at, notes) VALUES
    ('019a0000-000d-7000-8000-000000000001', '019a0000-0009-7000-8000-000000000006', '019a0000-0008-7000-8000-000000000021', '019a0000-000c-7000-8000-000000000021', 'Sleeve length needs shortening',        CURRENT_DATE - 4,  'open',        NULL,                      'Customer will collect on Thursday.'),
    ('019a0000-000d-7000-8000-000000000002', '019a0000-0009-7000-8000-000000000006', '019a0000-0008-7000-8000-000000000021', '019a0000-000c-7000-8000-000000000022', 'Collar stitching came loose',           CURRENT_DATE - 8,  'in_progress', NULL,                      NULL),
    ('019a0000-000d-7000-8000-000000000003', '019a0000-0009-7000-8000-000000000007', '019a0000-0008-7000-8000-000000000023', '019a0000-000c-7000-8000-000000000023', 'Customer requested wider cuffs',        CURRENT_DATE - 14, 'completed',   now() - interval '5 days', 'Chargeable — a change of mind rather than a fault.'),
    ('019a0000-000d-7000-8000-000000000004', '019a0000-0009-7000-8000-000000000005', '019a0000-0008-7000-8000-000000000024', '019a0000-000c-7000-8000-000000000024', 'Reported stain, found to be pre-existing', CURRENT_DATE - 1,  'cancelled',   NULL,                      'Nothing to rework.');

-- One of the two premade ghutras sold on invoice 06, in for altering: this
-- repair points at the sale line instead of an order.
INSERT INTO order_repairs (id, product_item_id, invoice_id, invoice_item_id, reason, reported_on, status) VALUES
    ('019a0000-000d-7000-8000-000000000005', '019a0000-000c-7000-8000-000000000001', '019a0000-0008-7000-8000-000000000025', '019a0000-000c-7000-8000-000000000025', 'Shorten to fit', CURRENT_DATE, 'open');

-- Only stages actually acted on are stored; everything else is derived as
-- pending. Stages are looked up by name because the reference seed lets
-- uuidv7() generate their ids. One checklist per order — a repair is tracked
-- by its own record and status above, not a second pass through these rows.
--
-- The spread is deliberate: order 01 not started, 02 at cutting, 03 and 04
-- at finishing (04 having skipped stitching), 05 through 07 fully checked,
-- 09 mid-run, 10 waiting on checking, and 11 started with no production
-- location assigned yet.
INSERT INTO order_stage_progress (order_id, stage_id, status, completed_at, location_id, notes)
SELECT v.order_id, s.id, v.status, v.completed_at, v.location_id, v.notes
FROM (VALUES
    -- Order 02: order cutting done, cutting next.
    ('019a0000-0009-7000-8000-000000000002'::uuid, 'order cutting', 'done',    now() - interval '9 days',  NULL::uuid, NULL::text),
    -- Order 03: through stitching, finishing next.
    ('019a0000-0009-7000-8000-000000000003'::uuid, 'order cutting', 'done',    now() - interval '9 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000003'::uuid, 'cutting',       'done',    now() - interval '8 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000003'::uuid, 'stitching',     'done',    now() - interval '5 days',  NULL::uuid, NULL::text),
    -- Order 04: stitching skipped, so finishing is next despite the gap.
    ('019a0000-0009-7000-8000-000000000004'::uuid, 'order cutting', 'done',    now() - interval '9 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000004'::uuid, 'cutting',       'done',    now() - interval '8 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000004'::uuid, 'stitching',     'skipped', now() - interval '6 days',  NULL::uuid, 'Reused the panel cut for the matching thobe.'),
    -- Order 05: the full run through checking.
    ('019a0000-0009-7000-8000-000000000005'::uuid, 'order cutting', 'done',    now() - interval '10 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000005'::uuid, 'cutting',       'done',    now() - interval '9 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000005'::uuid, 'stitching',     'done',    now() - interval '6 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000005'::uuid, 'finishing',     'done',    now() - interval '4 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000005'::uuid, 'ironing',       'done',    now() - interval '3 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000005'::uuid, 'checking',      'done',    now() - interval '3 days',  NULL::uuid, NULL::text),
    -- Order 06: completed, with two repairs recorded above.
    ('019a0000-0009-7000-8000-000000000006'::uuid, 'order cutting', 'done',    now() - interval '29 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000006'::uuid, 'cutting',       'done',    now() - interval '28 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000006'::uuid, 'stitching',     'done',    now() - interval '25 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000006'::uuid, 'finishing',     'done',    now() - interval '22 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000006'::uuid, 'ironing',       'done',    now() - interval '21 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000006'::uuid, 'checking',      'done',    now() - interval '21 days', NULL::uuid, NULL::text),
    -- Order 07: completed, with a completed repair recorded above.
    ('019a0000-0009-7000-8000-000000000007'::uuid, 'order cutting', 'done',    now() - interval '29 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000007'::uuid, 'cutting',       'done',    now() - interval '28 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000007'::uuid, 'stitching',     'done',    now() - interval '24 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000007'::uuid, 'finishing',     'done',    now() - interval '21 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000007'::uuid, 'ironing',       'done',    now() - interval '21 days', NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000007'::uuid, 'checking',      'done',    now() - interval '21 days', NULL::uuid, NULL::text),
    -- Order 09: mid-run.
    ('019a0000-0009-7000-8000-000000000009'::uuid, 'order cutting', 'done',    now() - interval '5 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000009'::uuid, 'cutting',       'done',    now() - interval '4 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-000000000009'::uuid, 'stitching',     'done',    now() - interval '2 days',  NULL::uuid, NULL::text),
    -- Order 10: made and ironed, waiting on checking.
    ('019a0000-0009-7000-8000-00000000000a'::uuid, 'order cutting', 'done',    now() - interval '6 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-00000000000a'::uuid, 'cutting',       'done',    now() - interval '5 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-00000000000a'::uuid, 'stitching',     'done',    now() - interval '3 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-00000000000a'::uuid, 'finishing',     'done',    now() - interval '1 days',  NULL::uuid, NULL::text),
    ('019a0000-0009-7000-8000-00000000000a'::uuid, 'ironing',       'done',    now() - interval '1 days',  NULL::uuid, NULL::text),
    -- Order 11: started, no production location assigned yet.
    ('019a0000-0009-7000-8000-00000000000b'::uuid, 'order cutting', 'done',    now() - interval '2 days',  NULL::uuid, NULL::text)
) AS v(order_id, stage_name, status, completed_at, location_id, notes)
JOIN order_stages s ON s.name = v.stage_name;

-- Assignment is independent of progress: order 01 assigns its untouched
-- current stage, order 09 assigns checking before it is reached, and order
-- 03 names who did an already-completed stage.
INSERT INTO order_stage_assignments (order_id, stage_id, assignee_id, assignee_name)
SELECT v.order_id, s.id, v.assignee_id, v.assignee_name
FROM (VALUES
    ('019a0000-0009-7000-8000-000000000001'::uuid, 'order cutting', 'mock-user-1', 'Ahmed Al-Sayed'),
    ('019a0000-0009-7000-8000-000000000003'::uuid, 'cutting',       'mock-user-2', 'Fatima Al-Zahrani'),
    ('019a0000-0009-7000-8000-000000000009'::uuid, 'checking',      'mock-user-3', 'Yusuf Al-Mutairi')
) AS v(order_id, stage_name, assignee_id, assignee_name)
JOIN order_stages s ON s.name = v.stage_name;

-- Sheets: everything already in work was printed, order 09 was changed since,
-- and the orders not started yet are waiting to be printed.
SELECT assume_order_sheets_printed(o.id)
FROM orders o
WHERE o.status <> 'pending'
   OR EXISTS (SELECT 1 FROM order_stage_progress p WHERE p.order_id = o.id);
UPDATE order_sheet_prints
SET sheet_version = 'before the change', printed_at = now() - interval '5 days'
WHERE order_number = (
    SELECT order_number FROM orders WHERE id = '019a0000-0009-7000-8000-000000000009'
);
