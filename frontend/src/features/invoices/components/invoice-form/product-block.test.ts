import { describe, expect, it } from 'vitest'
import type { Product } from '@/features/products/types/product'
import { productPickerOption } from './product-block'

const CAP: Product = {
  id: 'cap',
  name: 'Cap',
  sku: 'C-1',
  unitPrice: 5,
  isActive: true,
  locations: [
    { locationId: 'store-1', location: 'Store 1', quantity: 3 },
    { locationId: 'store-2', location: 'Store 2', quantity: 0 },
  ],
}

describe('productPickerOption', () => {
  it('enables a product in stock at the sold-from location', () => {
    expect(productPickerOption(CAP, 'store-1')).toEqual({
      value: 'cap',
      label: 'Cap (C-1)',
    })
  })

  it('disables a product out of stock at the sold-from location', () => {
    expect(productPickerOption(CAP, 'store-2')).toMatchObject({
      disabled: true,
      hint: 'Out of stock',
    })
  })

  it('uses stock anywhere before a location is chosen', () => {
    expect(productPickerOption(CAP, '').disabled).toBeUndefined()
    expect(productPickerOption({ ...CAP, locations: [] }, '').disabled).toBe(
      true,
    )
  })
})
