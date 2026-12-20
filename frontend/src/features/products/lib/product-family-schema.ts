import { z } from 'zod'
import { moneyInputSchema } from '@/lib/money'
import type { ProductFamilyValues } from '../hooks/use-product-families'
import type { ProductFamily } from '../types/product-family'

export const productFamilySchema = z.object({
  name: z.string().trim().min(1, 'Enter a family name.'),
  unitPrice: moneyInputSchema,
  // Also drop every variant's own price, so the whole family sells at this one.
  resetOverrides: z.boolean(),
})

export function productFamilyValues(
  family?: ProductFamily | null,
): ProductFamilyValues {
  return {
    name: family?.name ?? '',
    unitPrice: family?.unitPrice ?? '',
    resetOverrides: false,
  }
}
