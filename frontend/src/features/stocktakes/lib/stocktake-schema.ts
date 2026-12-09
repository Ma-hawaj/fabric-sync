import { z } from 'zod'

const note = z
  .string()
  .trim()
  .max(1000, 'Keep the note under 1,000 characters.')

export const startStocktakeSchema = z.object({
  locationId: z.string().min(1, 'Pick a location to count.'),
  note,
})

export type StartStocktakeFormValues = z.input<typeof startStocktakeSchema>

export function createEmptyStartStocktakeForm(
  locationId = '',
): StartStocktakeFormValues {
  return { locationId, note: '' }
}

export const closeStocktakeSchema = z.object({ note })

export type CloseStocktakeFormValues = z.input<typeof closeStocktakeSchema>

/**
 * A counted quantity as typed into the sheet: zero or more, at most two
 * decimal places (stock is NUMERIC(10, 2)). Blank is not a count — clearing
 * a count is its own action.
 */
export const countedQuantitySchema = z
  .string()
  .trim()
  .min(1, 'Enter a count.')
  .regex(/^\d+(\.\d{1,2})?$/, 'Enter zero or more, with up to two decimals.')
  .transform(Number)
  .refine((value) => value <= 99_999_999.99, 'Enter a smaller count.')

export type ParsedCount =
  { ok: true; value: number } | { ok: false; error: string }

/** The sheet's per-row input, parsed without a form: one field, saved alone. */
export function parseCount(text: string): ParsedCount {
  const result = countedQuantitySchema.safeParse(text)
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: result.error.issues[0]?.message ?? 'Invalid count.' }
}
