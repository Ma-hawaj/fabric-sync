-- One garment design cut from several materials is saved as one order per
-- material. The orders of such a group carry the same design_group: they share
-- their design slots (checked by the invoice service), the invoice form shows
-- them as one order with several materials, and the production sheet prints
-- their designs once. An opaque label with no table of its own; NULL for an
-- order on its own, which every existing order is.
ALTER TABLE orders ADD COLUMN design_group UUID;
