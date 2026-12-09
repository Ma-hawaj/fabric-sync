-- A scanned barcode resolves to a material by its SKU, so a SKU has to name
-- exactly one material, the way `products.sku` already does. Blank SKUs are
-- normalized to NULL by the service, and NULLs never collide.
--
-- Guarded so a database that already holds duplicate SKUs still boots: the
-- index is skipped with a warning, and scanning such a code reports it as
-- ambiguous until staff fix the duplicates and the index is created by hand
-- (`CREATE UNIQUE INDEX materials_sku_key ON materials (sku)`).
DO $$
BEGIN
    UPDATE materials SET sku = NULLIF(btrim(sku), '') WHERE sku IS DISTINCT FROM NULLIF(btrim(sku), '');

    IF EXISTS (
        SELECT 1 FROM materials WHERE sku IS NOT NULL GROUP BY sku HAVING COUNT(*) > 1
    ) THEN
        RAISE WARNING 'materials.sku has duplicates; materials_sku_key was not created';
    ELSE
        CREATE UNIQUE INDEX materials_sku_key ON materials (sku);
    END IF;
END
$$;
