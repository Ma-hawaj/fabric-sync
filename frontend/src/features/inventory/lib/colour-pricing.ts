import { isMoney } from '@/lib/money'

// The rule shared by the new-material and edit-material forms: a material in
// a family may leave its price to the family; one outside a family, or one
// given its own price, must enter all three. Mirrors `colour_prices` in
// backend/src/features/materials/service.rs.

export const PRICE_FIELDS = [
  'juniorPrice',
  'normalPrice',
  'largePrice',
] as const

export interface ColourPricingValues {
  familyId: string
  ownPrice: boolean
  // Whether the picked family has a price of its own to follow. Only an
  // imported family can lack one; its colours must then price themselves,
  // as `colour_prices` on the backend insists.
  familyPriced: boolean
  juniorPrice: number | ''
  normalPrice: number | ''
  largePrice: number | ''
}

export function needsOwnPrice(
  values: Pick<ColourPricingValues, 'familyId' | 'ownPrice' | 'familyPriced'>,
) {
  return !values.familyId || values.ownPrice || !values.familyPriced
}

/** Issues for the price fields, ready for a schema's `superRefine`. */
export function colourPriceIssues(values: ColourPricingValues) {
  if (!needsOwnPrice(values)) return []
  return PRICE_FIELDS.filter((field) => !isMoney(values[field])).map(
    (field) => ({
      message: 'Enter a nonnegative price with at most two decimal places.',
      path: [field],
    }),
  )
}

/** The price part of a create/update body: null prices follow the family. */
export function colourPricePayload(values: ColourPricingValues) {
  const own = needsOwnPrice(values)
  return {
    familyId: values.familyId || null,
    juniorPrice: own ? values.juniorPrice : null,
    normalPrice: own ? values.normalPrice : null,
    largePrice: own ? values.largePrice : null,
  }
}
