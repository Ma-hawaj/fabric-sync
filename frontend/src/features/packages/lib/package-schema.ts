import { z } from 'zod'
import { isMoney } from '@/lib/money'

const numberInputSchema = z.union([z.number(), z.literal('')])

export const packageFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a package name.'),
    price: numberInputSchema,
    thobeCount: numberInputSchema,
    anyFabric: z.boolean(),
    minFabricPrice: numberInputSchema,
    maxFabricPrice: numberInputSchema,
    products: z.array(
      z.object({
        key: z.string(),
        productId: z.string(),
        quantity: numberInputSchema,
      }),
    ),
    isActive: z.boolean(),
  })
  .superRefine((value, ctx) => {
    const issue = (message: string, path: Array<string | number>) =>
      ctx.addIssue({ code: 'custom', message, path })

    if (value.price === '' || value.price < 0 || !isMoney(value.price)) {
      issue('Enter a price of 0 or more.', ['price'])
    }
    const thobes = value.thobeCount === '' ? 0 : value.thobeCount
    if (!Number.isInteger(thobes) || thobes < 0 || thobes > 20) {
      issue('Enter a whole number of thobes from 0 to 20.', ['thobeCount'])
    }
    if (thobes === 0 && value.products.length === 0) {
      issue('Add at least one thobe or product.', ['thobeCount'])
    }
    const { minFabricPrice: min, maxFabricPrice: max } = value
    if (thobes > 0 && !value.anyFabric) {
      if (min === '' && max === '') {
        issue('Enter a lowest or highest fabric price.', ['maxFabricPrice'])
      }
      for (const name of ['minFabricPrice', 'maxFabricPrice'] as const) {
        const price = value[name]
        if (price !== '' && (price < 0 || !isMoney(price))) {
          issue('Enter a price of 0 or more.', [name])
        }
      }
      if (min !== '' && max !== '' && min > max) {
        issue('Enter a highest price at or above the lowest.', [
          'maxFabricPrice',
        ])
      }
    }

    const seen = new Set<string>()
    value.products.forEach((line, index) => {
      if (!line.productId) {
        issue('Pick a product.', ['products', index, 'productId'])
      } else if (seen.has(line.productId)) {
        issue('Each product can only be added once.', [
          'products',
          index,
          'productId',
        ])
      }
      seen.add(line.productId)
      if (line.quantity === '' || line.quantity < 0.01) {
        issue('Enter a quantity greater than 0.', [
          'products',
          index,
          'quantity',
        ])
      } else if (
        line.quantity > 99_999_999.99 ||
        Math.abs(line.quantity * 100 - Math.round(line.quantity * 100)) > 1e-6
      ) {
        issue('Enter a quantity with at most two decimal places.', [
          'products',
          index,
          'quantity',
        ])
      }
    })
  })
