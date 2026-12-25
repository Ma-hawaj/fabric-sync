import { z } from 'zod'
import { moneyInputSchema } from '@/lib/money'

// A product family created together with its sizes. Sizes follow the
// family's price (an own price is set afterwards, from the product form) and
// share one location for their opening stock.

export interface NewSizeDraft {
  key: string
  name: string
  sku: string
  // Blank means no opening stock for this size.
  quantity: number | ''
}

export function createEmptySize(name = ''): NewSizeDraft {
  return { key: crypto.randomUUID(), name, sku: '', quantity: '' }
}

/** Common sizes, offered as a starting row each. */
export const STARTER_SIZES = ['S', 'M', 'L'] as const

/** "Shemagh S" — a size row named after its family. */
export function sizeName(familyName: string, size: string) {
  const name = familyName.trim()
  return name ? `${name} ${size}` : size
}

export function createEmptyNewProductFamilyForm() {
  return {
    name: '',
    unitPrice: '' as number | '',
    locationId: '',
    sizes: STARTER_SIZES.map((size) => createEmptySize(size)),
  }
}
export type NewProductFamilyFormValues = ReturnType<
  typeof createEmptyNewProductFamilyForm
>

/** How size names are compared: case, spacing and padding don't count. */
export function sizeNameKey(name: string) {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

export const newProductFamilySchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a family name.'),
    unitPrice: moneyInputSchema,
    locationId: z.string(),
    sizes: z
      .array(
        z.object({
          key: z.string(),
          name: z.string().trim().min(1, 'Enter a size name.'),
          sku: z.string(),
          quantity: z.union([
            z.number().positive('Enter a quantity greater than 0.'),
            z.literal(''),
          ]),
        }),
      )
      .min(1, 'Add at least one size.'),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>()
    value.sizes.forEach((size, index) => {
      const name = sizeNameKey(size.name)
      if (!name) return
      if (seen.has(name))
        ctx.addIssue({
          code: 'custom',
          message: 'This size is already listed.',
          path: ['sizes', index, 'name'],
        })
      seen.add(name)
    })
    if (!value.locationId && value.sizes.some((size) => size.quantity !== ''))
      ctx.addIssue({
        code: 'custom',
        message: 'Pick where the opening stock is.',
        path: ['locationId'],
      })
  })

/** The `POST /product-families` body: the family plus its sizes. */
export function newProductFamilyPayload(values: NewProductFamilyFormValues) {
  return {
    name: values.name.trim(),
    unitPrice: values.unitPrice === '' ? 0 : values.unitPrice,
    variants: values.sizes.map((size) => ({
      name: size.name.trim(),
      sku: size.sku.trim() || null,
      entries:
        size.quantity === '' || !values.locationId
          ? []
          : [{ locationId: values.locationId, quantity: size.quantity }],
    })),
  }
}
