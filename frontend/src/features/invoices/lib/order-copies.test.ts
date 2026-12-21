import { describe, expect, it } from 'vitest'
import { MAX_ORDER_COPIES, orderCopies } from './order-copies'
import { createEmptyOrder } from '../types/invoice-form'

describe('orderCopies', () => {
  const saved = {
    ...createEmptyOrder(),
    collar: 'round',
    materialAmount: 3.5,
    originalOrderId: 'saved-order',
    packageKey: 'package-1',
  }

  it('makes new, unpackaged orders with their own keys', () => {
    const copies = orderCopies(saved, 3)
    expect(copies).toHaveLength(3)
    expect(new Set([saved.key, ...copies.map((copy) => copy.key)]).size).toBe(4)
    for (const copy of copies) {
      expect(copy).toMatchObject({ collar: 'round', materialAmount: 3.5 })
      expect(copy.originalOrderId).toBeUndefined()
      expect(copy.packageKey).toBeUndefined()
    }
  })

  it('keeps only the designs when each copy gets its own fabric', () => {
    const shopOrder = {
      ...saved,
      materialSource: 'shop' as const,
      materialId: 'linen',
      materialLocationId: 'store',
      productionLocationId: 'workshop',
      moreDetails: 'Double stitching',
      isUrgent: true,
      price: 25,
    }
    const [copy] = orderCopies(shopOrder, 1, 'designs')
    expect(copy).toMatchObject({
      collar: 'round',
      moreDetails: 'Double stitching',
      materialAmount: 3.5,
      materialId: '',
      materialLocationId: '',
      productionLocationId: '',
      isUrgent: false,
      price: '',
    })
    expect(copy.key).not.toBe(saved.key)
    expect(copy.originalOrderId).toBeUndefined()
    expect(copy.packageKey).toBeUndefined()
  })

  it('clamps the count to whole copies within the limit', () => {
    expect(orderCopies(saved, 0)).toHaveLength(0)
    expect(orderCopies(saved, 2.7)).toHaveLength(2)
    expect(orderCopies(saved, 500)).toHaveLength(MAX_ORDER_COPIES)
  })
})
