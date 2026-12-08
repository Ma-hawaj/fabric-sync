import { z } from 'zod'
import type { Material } from '../types/inventory'
import { colourPriceIssues } from './colour-pricing'

const priceInputSchema = z.union([z.number(), z.literal('')])

export const materialEditSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a material name.'),
    sku: z.string(),
    familyId: z.string(),
    ownPrice: z.boolean(),
    familyPriced: z.boolean(),
    unit: z.string().trim().min(1, 'Pick a unit.'),
    juniorPrice: priceInputSchema,
    normalPrice: priceInputSchema,
    largePrice: priceInputSchema,
  })
  .superRefine((value, ctx) => {
    for (const issue of colourPriceIssues(value))
      ctx.addIssue({ code: 'custom', ...issue })
  })

// The price fields start at the effective price, so ticking "own price" on a
// colour that follows its family begins from the family's figures.
export function materialEditValues(material: Material) {
  return {
    name: material.name,
    sku: material.sku ?? '',
    familyId: material.familyId ?? '',
    ownPrice: material.priceOverridden,
    // Refreshed from the family once it loads (see ColourPriceFields).
    familyPriced: true,
    unit: material.unit,
    juniorPrice: material.juniorPrice ?? ('' as const),
    normalPrice: material.normalPrice ?? ('' as const),
    largePrice: material.largePrice ?? ('' as const),
  }
}
export type MaterialEditValues = ReturnType<typeof materialEditValues>
