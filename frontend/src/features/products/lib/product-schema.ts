import { z } from 'zod'
import { needsOwnPrice } from '../types/product-form'

// A blank string means "not entered yet" — mirrors NumberInput in
// types/product-form.ts.
const quantityInputSchema = z.union([
  z.number().positive('Enter a quantity greater than 0.'),
  z.literal(''),
])

// Any number here; whether it must be 0 or more depends on `needsOwnPrice`,
// below, since a size following its family price hides (and ignores) it.
const priceInputSchema = z.union([z.number(), z.literal('')])

const stockEntrySchema = z
  .object({
    key: z.string(),
    locationId: z.string(),
    quantity: quantityInputSchema,
  })
  .superRefine((entry, ctx) => {
    if (!entry.locationId) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a location.',
        path: ['locationId'],
      })
    }

    if (entry.quantity === '') {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a quantity.',
        path: ['quantity'],
      })
    }
  })

const stockEntriesSchema = z
  .array(stockEntrySchema)
  .superRefine((entries, ctx) => {
    const seenLocations = new Set<string>()
    entries.forEach((entry, index) => {
      if (!entry.locationId || !seenLocations.has(entry.locationId)) {
        seenLocations.add(entry.locationId)
        return
      }

      ctx.addIssue({
        code: 'custom',
        message: 'Each location can only be added once.',
        path: [index, 'locationId'],
      })
    })
  })

/** Receiving stock for an existing product (the Add Stock dialog). */
export const productStockSchema = z.object({ entries: stockEntriesSchema })

export const productFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a product name.'),
    sku: z.string(),
    unitPrice: priceInputSchema,
    familyId: z.string(),
    ownPrice: z.boolean(),
    isActive: z.boolean(),
    // Stock is optional — a product can be catalogued before any arrives.
    entries: stockEntriesSchema,
  })
  .superRefine((value, ctx) => {
    if (needsOwnPrice(value) && value.unitPrice === '') {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a price.',
        path: ['unitPrice'],
      })
    }
    if (needsOwnPrice(value) && value.unitPrice !== '' && value.unitPrice < 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a price of 0 or more.',
        path: ['unitPrice'],
      })
    }
  })
