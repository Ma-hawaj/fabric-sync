import { z } from 'zod'
import { moneyInputSchema } from '@/lib/money'
import type { MaterialFamily } from '../types/material-family'

export const materialFamilySchema = z.object({
  name: z.string().trim().min(1, 'Enter a family name.'),
  juniorPrice: moneyInputSchema,
  normalPrice: moneyInputSchema,
  largePrice: moneyInputSchema,
  // Also drop every colour's own price, so the whole family sells at this one.
  resetOverrides: z.boolean(),
})

export function materialFamilyValues(family?: MaterialFamily | null) {
  return {
    name: family?.name ?? '',
    juniorPrice: family?.juniorPrice ?? ('' as const),
    normalPrice: family?.normalPrice ?? ('' as const),
    largePrice: family?.largePrice ?? ('' as const),
    resetOverrides: false,
  }
}
export type MaterialFamilyFormValues = ReturnType<typeof materialFamilyValues>
