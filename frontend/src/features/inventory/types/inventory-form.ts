import type { ReactFormExtendedApi } from '@tanstack/react-form'

export type StockEntryMode = 'existing' | 'new'

// A blank string means "not entered yet" for a numeric field, distinct from 0.
export type NumberInput = number | ''

export interface StockEntryDraft {
  key: string
  locationId: string
  quantity: NumberInput
}

export interface InventoryFormValues {
  mode: StockEntryMode

  // mode: 'existing'
  materialId: string

  // mode: 'new'
  name: string
  sku: string
  unit: string
  // Fabric family this colour joins; blank means ungrouped, matching the
  // backend's NULL. A family colour follows the family's price unless
  // `ownPrice` is set.
  familyId: string
  ownPrice: boolean
  // Whether that family has a price to follow (kept in step by
  // ColourPriceFields); an unpriced family's colour must price itself.
  familyPriced: boolean

  juniorPrice: NumberInput
  normalPrice: NumberInput
  largePrice: NumberInput
  entries: StockEntryDraft[]
}

// The validator generic slots are left as `any` — this form has no
// per-field validators, only a schema-level one, so pinning them down
// would just be 11 extra type params for no benefit.
export type InventoryFormApi = ReactFormExtendedApi<
  InventoryFormValues,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any
>

export function createEmptyStockEntry(): StockEntryDraft {
  return {
    key: crypto.randomUUID(),
    locationId: '',
    quantity: '',
  }
}

export function createEmptyInventoryForm(): InventoryFormValues {
  return {
    mode: 'existing',
    materialId: '',
    name: '',
    sku: '',
    unit: 'meters',
    familyId: '',
    ownPrice: false,
    familyPriced: true,
    juniorPrice: '',
    normalPrice: '',
    largePrice: '',
    entries: [createEmptyStockEntry()],
  }
}
