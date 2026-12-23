import { needsOwnPrice } from '../types/product-form'
import type {
  ProductFormValues,
  ProductStockEntryDraft,
} from '../types/product-form'

// Rows left completely blank are dropped rather than sent as zeroes — stock is
// optional on both the create and edit forms.
export function stockEntriesPayload(entries: ProductStockEntryDraft[]) {
  return entries
    .filter((entry) => entry.locationId && entry.quantity !== '')
    .map((entry) => ({
      locationId: entry.locationId,
      quantity: entry.quantity === '' ? 0 : entry.quantity,
    }))
}

/** POST /products: a variant that follows its family sends no price. */
export function createProductPayload(values: ProductFormValues) {
  return {
    name: values.name,
    sku: values.sku.trim() || null,
    familyId: values.familyId || null,
    unitPrice: needsOwnPrice(values)
      ? values.unitPrice === ''
        ? 0
        : values.unitPrice
      : null,
    entries: stockEntriesPayload(values.entries),
  }
}

/**
 * PATCH /products/:id: the family and price as the form shows them, said in
 * the API's terms (leave the family, follow its price, or set one).
 */
export function updateProductPricing(
  values: Pick<ProductFormValues, 'familyId' | 'ownPrice' | 'unitPrice'>,
) {
  const family = values.familyId
    ? { familyId: values.familyId }
    : { removeFromFamily: true }
  const price = needsOwnPrice(values)
    ? { unitPrice: values.unitPrice === '' ? 0 : values.unitPrice }
    : { followFamilyPrice: true }
  return { ...family, ...price }
}
