-- Fabric families own the garment price shared by their colour variants.
--
-- A family ("Zabrjad") groups the colours of one fabric ("Zabrjad 1",
-- "Zabrjad 2", ...). The family carries the junior/normal/large prices; a
-- colour's own price columns become an optional override, so the price a
-- colour is sold at is COALESCE(colour, family). Changing a family's price
-- therefore reprices every colour that hasn't been given its own price, and
-- issued invoices are unaffected because they snapshot unit prices.
--
-- Materials without a family keep pricing themselves exactly as before.
CREATE TABLE material_families (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    name TEXT NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    junior_price NUMERIC(10, 2) CHECK (junior_price >= 0),
    normal_price NUMERIC(10, 2) CHECK (normal_price >= 0),
    large_price NUMERIC(10, 2) CHECK (large_price >= 0),
    CHECK ((junior_price IS NULL AND normal_price IS NULL AND large_price IS NULL)
        OR (junior_price IS NOT NULL AND normal_price IS NOT NULL AND large_price IS NOT NULL))
);

ALTER TABLE materials ADD COLUMN family_id UUID REFERENCES material_families(id);
CREATE INDEX materials_family_id_idx ON materials (family_id);

-- One family per distinct free-text family name the materials already carry.
INSERT INTO material_families (name)
SELECT DISTINCT family FROM materials WHERE family IS NOT NULL AND btrim(family) <> '';

UPDATE materials m
SET family_id = f.id
FROM material_families f
WHERE f.name = m.family;

-- A family's price is the price most of its colours already have (ties go to
-- the most recently created colour). Colours already at that price drop their
-- own copy and follow the family; colours priced differently keep theirs as
-- an override, so no priced colour's price changes during the migration.
-- A colour that had no price at all now follows its family's: grouping a
-- fabric's colours is exactly so an unpriced colour sells at the family
-- price. A family whose colours were all unpriced stays unpriced.
WITH price_counts AS (
    SELECT id, family_id, junior_price, normal_price, large_price,
        count(*) OVER (PARTITION BY family_id, junior_price, normal_price, large_price) AS colours
    FROM materials
    WHERE family_id IS NOT NULL AND normal_price IS NOT NULL
), chosen AS (
    SELECT DISTINCT ON (family_id) *
    FROM price_counts
    ORDER BY family_id, colours DESC, id DESC
)
UPDATE material_families f
SET junior_price = c.junior_price,
    normal_price = c.normal_price,
    large_price = c.large_price
FROM chosen c
WHERE c.family_id = f.id;

UPDATE materials m
SET junior_price = NULL, normal_price = NULL, large_price = NULL
FROM material_families f
WHERE m.family_id = f.id
  AND m.junior_price = f.junior_price
  AND m.normal_price = f.normal_price
  AND m.large_price = f.large_price;

ALTER TABLE materials DROP COLUMN family;
