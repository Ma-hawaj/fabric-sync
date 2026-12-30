import { describe, expect, it } from 'vitest'
import { soldProductOption } from './sold-products'
import type { SoldProduct } from '../types/orders'

const product: SoldProduct = {
  id: 'item-1',
  invoiceId: 'sale-1',
  invoiceNumber: 12,
  invoiceDate: '2026-12-01T10:00:00Z',
  productName: 'Black Bisht',
  quantity: 2,
  available: 2,
  customers: [
    { customerId: 'customer-1', name: 'Ali Hasan', mobileNo: '39001234' },
  ],
  branchId: null,
  branchName: null,
}

describe('soldProductOption', () => {
  it("can't be chosen for a visit by someone the sale doesn't name", () => {
    const option = soldProductOption(product, 0, 'customer-2')
    expect(option.disabled).toBe(true)
    expect(option.hint).toBe('Another customer')
  })

  it("stays available for the sale's customer and for a walk-in sale", () => {
    expect(soldProductOption(product, 0, 'customer-1').disabled).toBe(false)
    expect(
      soldProductOption({ ...product, customers: [] }, 0, 'customer-2')
        .disabled,
    ).toBe(false)
  })

  it('runs out once every piece is on the visit', () => {
    const option = soldProductOption(product, 2, 'customer-1')
    expect(option.disabled).toBe(true)
    expect(option.hint).toBe('None left to repair')
  })
})
