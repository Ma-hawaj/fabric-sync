# Prices that change while an invoice form is open

Staff can open the invoice form, take a few minutes with the customer, and save. If a price the backend looks up changes in that time, the saved invoice can differ from the total staff saw. The backend's prices are always the ones saved. The question is whether staff are told before an invoice saves at a price they didn't see.

## What is protected today

| Price                              | Where it comes from on save                                            | Stale-price check                                                                                                                    |
| ---------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| VAT rate                           | `VAT_RATE`                                                             | Yes. The form sends `expectedVatRate`; a mismatch is a 409 ("VAT rate has changed…").                                                |
| Delivery charge                    | `DELIVERY_CHARGE`                                                      | Yes. The form sends `expectedDeliveryCharge` (see [delivery-pricing.md](delivery-pricing.md)).                                       |
| Retail products and material lines | The `unitPrice` (products) or `lineTotal` (materials) the form submits | Not needed. The list price only prefills the form, and the backend saves the submitted price, so the invoice matches what staff saw. |

## What is not protected

The backend prices these from its own catalog or settings and ignores any total the form sends (`price_order` in `invoices/service.rs`). Nothing tells it what staff were shown:

| Price                                                | Source                                               | Changed by                     |
| ---------------------------------------------------- | ---------------------------------------------------- | ------------------------------ |
| Fabric prices for a thobe (junior, normal and large) | `materials`                                          | Staff, in Inventory            |
| Design option costs (collar, sleeve, pockets…)       | `design_options`                                     | Staff, in Design Options       |
| Package price and contents                           | `packages`                                           | Staff, in Packages             |
| Urgent charge rule                                   | `URGENT_ORDER_CHARGE` and `URGENT_ORDER_CHARGE_UNIT` | Configuration, after a restart |
| Base price for customer-supplied fabric              | `CUSTOMER_MATERIAL_BASE_PRICE`                       | Configuration, after a restart |

If one of these changes between opening the form and saving it, the invoice saves at the new price without a warning. The total, VAT and balance due follow the new price. A payment taken at the old total then leaves an unexpected balance, or an overpayment that the backend refuses.

The three catalog rows are the realistic cases, because staff can change them during opening hours. The two settings only change with a restart, so they are unlikely to change while a form is open.

Editing an invoice is mostly safe. An unchanged order keeps its saved price (`retained_pricing`), and a kept package keeps its sold price and shares. Only lines that are added or changed are priced from today's catalog.

## How to close the gap

Follow the existing VAT and delivery-charge pattern: the form sends what it showed, and the backend refuses with a 409 if that no longer matches.

- **Per value:** send the expected figure next to each item, for example a thobe's expected price and a package's `expectedPrice`. The backend compares it after pricing. This is simple and catches price changes. It does not catch changes that leave the price the same, such as a package's contents.
- **Per row revision (preferred for catalog rows):** add a `revision` column to `materials`, `design_options` and `packages`, raised by a `BEFORE UPDATE` trigger like `notification_revision` in `0003_readiness_and_revisions.sql`. The list endpoints return it, the form sends back the revisions it priced from, and any mismatch is a 409. One comparison then covers every field of the row.

On a 409, the form should refetch the affected rows and reprice the draft. Staff review the new total and save again. The submitted figures are only a check: the backend's own price is still the one saved.
