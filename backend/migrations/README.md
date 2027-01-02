# Database baseline

These migrations describe a fresh PostgreSQL 18+ database. They were consolidated
before deployment; there is no upgrade path from the previous migration history.

SQLx applies the files in version order:

1. `0001_core_schema.sql` creates the business tables, including independent stock, pickup, and production capabilities and the complete
   order lifecycle (`pending`, `ready`, `collected`), customer addresses,
   notification preferences, invoice collection method, a separate issuing branch
   with its saved name, per-order urgency and automatic charges, and the saved
   VAT-inclusive delivery fee. Pickup invoices have no delivery fee. Delivery uses
   the customer address; the existing invoice branch is the pickup destination.
   Invoices snapshot the applied VAT rate and rounded
   taxable/VAT amounts so later configuration changes cannot alter issued tax figures. The invoice charge column stores the computed sum of its
   order charges. Numeric measurements use three decimal places to preserve
   eighth-inch fractions. Material SKUs are unique (blank SKUs
   are stored as NULL), as product SKUs are. Armhole, sleeve length, bottom and sleeve half are text, since the sheet writes them as pairs, sums and ranges ("22 - 33", "26/26 ½", "30 + 5 ½", "7 - 17 ½"). `measurements.notes` holds free-form remarks. Fabric families
   (`material_families`, names unique ignoring case) own the junior/normal/large price their colours share;
   `materials.family_id` links a colour to its family, and a colour's own
   prices are an optional override (effective price `COALESCE(colour, family)`). Gift card recipient names and phone numbers are
   declared here. Direct material sales are invoice items with a material reference,
   the stock location, and a description/unit snapshot; they share the existing
   return-credit and refund tables. Gift-card issuer attribution, replacement
   links, original-card traversal, and the invoice voucher-accounting view are
   part of this original baseline. A repair is billed on its own invoice
   (`invoices.kind = 'repair'`, one `repair` line per garment, several repairs per
   invoice); `order_repairs.invoice_id`/`invoice_item_id` are required and the
   repair holds no money of its own. A card may have at most one direct replacement;
   sale history stays attached to the original card. Legacy orders may have an
    unknown fabric source with a null material reference; shop/customer material
    constraints remain enforced. The staff-editable design catalog carries a
    per-category default flag, backed by a partial unique index so new invoices
    preselect exactly one choice per design slot.

    Packages (a staff-edited catalog of products and garments at one price) are
    part of the baseline: a sold package is an `invoice_packages` row that its
    orders and product lines point back to.

    Product families (`product_families`) group the sizes or colours of a retail
    product: each variant is a `products` row with `family_id`, and its nullable
    `unit_price` overrides the family's. A package item names either a product
    or a family (`package_products.family_id`); the variant chosen at the sale
    keeps `invoice_items.package_family_id` so an edit can swap it.

    The invoice audit trails are part of the baseline too:
    `invoice_edit_events` records invoice creation and each edit (actor,
    timestamp, before/after totals and a field-level JSON diff), and
    `invoice_payment_corrections` records manager edits and removals of
    recorded payments (before/after amount and method, reason, actor, and
    the payment's original time, pickup and taker, so a removed payment
    still shows where it happened). A
    payment row is corrected in place, so every balance that sums
    `invoice_payments` needs no voided-row filter. Payments, collections,
    returns and refunds stay in their own ledgers and are merged into the
    history read, not duplicated.

 2. `0002_notification_schema.sql` creates immutable notification requests, PDF and
    JPEG artifacts (invoice PDFs, invoice-linked ready cards and gift-card JPEGs),
    shared notification previews and approvals, recipients, delivery
    attempts, and webhook storage. Invoice, pickup, repair-ready, collection
   (`invoice_collected`/`repair_collected` requests, `invoice_collected`
   notifications — declared ahead of the sending code), and gift-card
   sends use the same delivery queue and require a parent request through
   mandatory foreign keys. Manual previews create no outstanding work
   until approved, and existing/imported records are not backfilled. Staff
   dismissals of outstanding requests are stored beside the immutable requests;
   a dismissed request leaves the attention queue until restored, superseded by
   a newer request, or followed by an approved send.
   The same file holds the disabled-by-default WhatsApp automatic reply
   settings (including an optional link button), durable per-customer
   cooldowns, and a message-ID-deduplicated reply queue independent of
   approved business notifications.
3. `0003_readiness_and_revisions.sql` creates the invoice-readiness view and the
   triggers that serialize related writes and invalidate outdated previews.
   Readiness excludes closed orders, and credits/refunds invalidate previews.
   It also holds the stock ledger's triggers: one on `material_stock` and
   `product_stock` that records every quantity change in `stock_movements`,
   and one that refuses updates and deletes on the ledger itself.
4. `0004_list_indexes.sql` adds indexes used by list queries and joins, including
   gift-card sale and return-line lookups, the unique index allowing one
   closure per garment, the stock ledger's per-item, newest-first,
   per-invoice and per-stocktake lookups, and the partial unique index that
   allows one open stocktake per location.

Later changes are ordinary migrations on top of the baseline:

5. `0005_order_design_groups.sql` adds `orders.design_group`, which ties the
   orders of one garment design cut from several materials (an opaque UUID
   label with no table; NULL for an order on its own).
6. `0006_collection_undos.sql` adds `order_collection_undos`, the record of each
   collection a manager reversed: when it had been collected, who undid it, when
   and why. It is a new migration, so databases already on the baseline pick it up.
7. `0007_product_repairs.sql` lets a repair be of a premade product's sale line
   instead of an order (exactly one of `order_id`/`product_item_id`), adds the
   `repair_garments` view that resolves both kinds, and replaces
   `lock_order_invoice()` to match.
9. `0009_order_sheet_prints.sql` (8 is left for the branch closing migration, which
   is in review alongside it; either can be applied first) adds `order_sheet_prints`, the production sheet
   each order was last printed on (keyed by order number, which survives an
   invoice edit), and `order_sheet_version`, the fingerprint that tells whether
   the order has changed since. Every order already there when it runs is
   recorded as printed at an unknown time.
10. `0010_sheet_reprint_dismissals.sql` adds staff's "no reprint needed" to
    `order_sheet_prints`: the changed version it was given for, when and by whom.

The core schema also holds the stock ledger: `stock_movements` (one
append-only table for materials and products: signed change, resulting balance,
reason, source references, actor and note) and a per-location `reorder_level`
on `material_stock` and `product_stock` (default 10; NULL means never low). The
baseline assumes a fresh database, so there is no opening-balance backfill.
Stocktakes (`stocktakes`, a saved draft count per location, and
`stocktake_lines`, one saved count per item, and `stocktake_item_versions`,
the version every save or clear of an item's count takes from
`stocktake_item_version_seq`) sit beside it; a confirmed
stocktake writes `stocktake` movements that reference it through
`stock_movements.stocktake_id`.

The core schema also holds each production stage's staff list
(`order_stage_workers`: stage id + Zitadel user id). Only those people can be
assigned to the stage; a stage with no rows can't be assigned.

The core schema defines readable customer IDs (`C-6216`) and permanent
per-customer measurement IDs (`C-6216-001`) alongside their UUID keys.
Customer numbers are assigned by a `BEFORE INSERT` trigger from a counter row
(`customer_number_counter`), like invoice numbers, so they are gapless: an insert
that rolls back returns its number, where a sequence would have skipped it. A
second trigger refuses changes to a saved number. Staff may choose a number
when creating a customer (`POST /customers` with `customerNumber`); it must be
free (409 otherwise), and a number above the counter moves the counter up to it. The workbook
importer preserves each customer's highest legacy Measurement No and advances
the counter beyond the workbook's range. A measurement counter and insert trigger serialize concurrent
saves and retain used numbers after deletion. Imports and app-created snapshots
use the same allocation trigger.

The core schema also defines return credits and lines, refund payouts,
cancellation details, original fabric stock locations, and balance/outcome views.
Return lines store their chosen restock location with a foreign key and require a
destination exactly when stock was restored; the original sale location remains
on the invoice item.
Adjustment retry checks store a 32-byte SHA-256 hash, not the request JSON;
structured credit, stock and refund records retain the audit details.
Standalone payments also store paired request IDs/hashes with per-invoice
uniqueness. Both columns remain null for creation, collection and import writes.
The core baseline also stores `invoices.created_by` and
`invoice_payments.recorded_by` as nullable authenticated staff subjects. Application
writes populate them; imports without a known actor leave them null.

Reference data, the design catalog, and optional demo data live in `backend/seeds/`
and are loaded separately. Future deployed schema changes should be added as new
migrations rather than editing this baseline.
