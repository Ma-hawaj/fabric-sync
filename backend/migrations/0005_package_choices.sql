-- A package item can offer a choice between several products and families
-- ("Ghutra or any size of Shemagh"), one picked per piece at the sale. Such an
-- item names neither itself: its options are listed in package_product_options.
ALTER TABLE package_products
    DROP CONSTRAINT package_products_check,
    ADD CONSTRAINT package_products_check
        CHECK (product_id IS NULL OR family_id IS NULL);

CREATE TABLE package_product_options (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    package_product_id UUID NOT NULL REFERENCES package_products(id) ON DELETE CASCADE,
    product_id UUID REFERENCES products(id),
    family_id UUID REFERENCES product_families(id),
    CHECK ((product_id IS NULL) <> (family_id IS NULL)),
    UNIQUE (package_product_id, product_id),
    UNIQUE (package_product_id, family_id)
);

-- The options a choice was sold with, so an edit can swap the pick without a
-- later catalog edit changing what the sale allowed. `choice_id` groups one
-- item's options; it is the catalog item's id when first sold, with no foreign
-- key because a package edit replaces its items.
CREATE TABLE invoice_package_options (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_package_id UUID NOT NULL REFERENCES invoice_packages(id) ON DELETE CASCADE,
    choice_id UUID NOT NULL,
    product_id UUID REFERENCES products(id),
    family_id UUID REFERENCES product_families(id),
    CHECK ((product_id IS NULL) <> (family_id IS NULL)),
    UNIQUE (invoice_package_id, choice_id, product_id),
    UNIQUE (invoice_package_id, choice_id, family_id)
);

-- On a packaged line picked for a choice: which one. An "any variant of" item
-- keeps using package_family_id.
ALTER TABLE invoice_items
    ADD COLUMN package_choice_id UUID,
    ADD CONSTRAINT invoice_items_package_choice_check CHECK (
        package_choice_id IS NULL
        OR (invoice_package_id IS NOT NULL AND package_family_id IS NULL)
    );
