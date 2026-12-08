import { z } from 'zod'
import { moneyInputSchema } from '@/lib/money'

// A family created together with its colours. Colours follow the family's
// price (an own price is set afterwards, from Edit Material) and share one
// unit and, optionally, one location for their opening stock.

export interface NewColourDraft {
  key: string
  name: string
  sku: string
  // Blank means no opening stock for this colour.
  quantity: number | ''
}

export function createEmptyColour(name = ''): NewColourDraft {
  return { key: crypto.randomUUID(), name, sku: '', quantity: '' }
}

export function createEmptyNewFamilyForm() {
  return {
    name: '',
    unit: 'meters',
    juniorPrice: '' as number | '',
    normalPrice: '' as number | '',
    largePrice: '' as number | '',
    locationId: '',
    colours: [createEmptyColour()],
  }
}
export type NewFamilyFormValues = ReturnType<typeof createEmptyNewFamilyForm>

/** The suggested name for the next colour row: "Zabrjad 3". */
export function nextColourName(familyName: string, rowCount: number) {
  const name = familyName.trim()
  return name ? `${name} ${rowCount + 1}` : ''
}

/** How colour names are compared: case, spacing and padding don't count. */
export function colourNameKey(name: string) {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * The next suggested colour name not already on the form: after "Zabrjad 2"
 * is removed from three rows, adding one suggests "Zabrjad 2" again rather
 * than a second "Zabrjad 3".
 */
export function uniqueColourName(familyName: string, existing: string[]) {
  if (!familyName.trim()) return ''
  const taken = new Set(existing.map(colourNameKey))
  for (let index = 0; ; index++) {
    const name = nextColourName(familyName, index)
    if (!taken.has(colourNameKey(name))) return name
  }
}

export const newFamilySchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a family name.'),
    unit: z.string().min(1, 'Pick a unit.'),
    juniorPrice: moneyInputSchema,
    normalPrice: moneyInputSchema,
    largePrice: moneyInputSchema,
    locationId: z.string(),
    colours: z
      .array(
        z.object({
          key: z.string(),
          name: z.string().trim().min(1, 'Enter a colour name.'),
          sku: z.string(),
          quantity: z.union([
            z.number().positive('Enter a quantity greater than 0.'),
            z.literal(''),
          ]),
        }),
      )
      .min(1, 'Add at least one colour.'),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>()
    value.colours.forEach((colour, index) => {
      const name = colourNameKey(colour.name)
      if (!name) return
      if (seen.has(name))
        ctx.addIssue({
          code: 'custom',
          message: 'This colour is already listed.',
          path: ['colours', index, 'name'],
        })
      seen.add(name)
    })
    if (
      !value.locationId &&
      value.colours.some((colour) => colour.quantity !== '')
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Pick where the opening stock is.',
        path: ['locationId'],
      })
  })

/** The `POST /material-families` body: the family plus its colours. */
export function newFamilyPayload(values: NewFamilyFormValues) {
  return {
    name: values.name.trim(),
    juniorPrice: values.juniorPrice,
    normalPrice: values.normalPrice,
    largePrice: values.largePrice,
    colours: values.colours.map((colour) => ({
      name: colour.name.trim(),
      sku: colour.sku.trim() || null,
      unit: values.unit,
      entries:
        colour.quantity === '' || !values.locationId
          ? []
          : [{ locationId: values.locationId, quantity: colour.quantity }],
    })),
  }
}
