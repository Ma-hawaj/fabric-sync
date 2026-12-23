import type { Product } from './product'

// A blank string means "not entered yet" for a numeric field, distinct from 0.
export type NumberInput = number | ''

export interface ProductStockEntryDraft {
  key: string
  locationId: string
  quantity: NumberInput
}

export interface ProductFormValues {
  name: string
  sku: string
  unitPrice: NumberInput
  // '' for a product outside any family.
  familyId: string
  // A variant follows its family's price unless this is ticked; a product
  // outside a family always has its own.
  ownPrice: boolean
  isActive: boolean
  // Opening quantities for a new product. Editing never changes stock, so
  // the edit form leaves this empty and doesn't show it.
  entries: ProductStockEntryDraft[]
}

export function createEmptyProductStockEntry(): ProductStockEntryDraft {
  return {
    key: crypto.randomUUID(),
    locationId: '',
    quantity: '',
  }
}

// Stock starts empty rather than with one blank row: a product can be
// catalogued before any of it arrives.
export function createEmptyProductForm(): ProductFormValues {
  return {
    name: '',
    sku: '',
    unitPrice: '',
    familyId: '',
    ownPrice: false,
    isActive: true,
    entries: [],
  }
}

export function productToFormValues(product: Product): ProductFormValues {
  return {
    name: product.name,
    sku: product.sku ?? '',
    unitPrice: product.unitPrice,
    familyId: product.familyId ?? '',
    ownPrice: product.priceOverridden,
    isActive: product.isActive,
    entries: [],
  }
}

/** Whether the form has to carry a price of its own. */
export function needsOwnPrice(values: {
  familyId: string
  ownPrice: boolean
}): boolean {
  return !values.familyId || values.ownPrice
}
