import { describe, expect, it } from 'vitest'
import type { Product } from '@/features/products/types/product'
import type { Material } from '../types/materials'
import {
  createEmptyMaterialLine,
  createEmptyProductLine,
} from '../types/invoice-form'
import type { InvoiceProductDraft } from '../types/invoice-form'
import { addScannedMaterial, addScannedProduct } from './scan-lines'
import type { ScanUnavailable, ScannedLines } from './scan-lines'

const product: Product = {
  id: 'p-1',
  name: 'Cufflinks',
  sku: 'CL-1',
  unitPrice: 12.5,
  familyId: null,
  familyName: null,
  priceOverridden: true,
  isActive: true,
  lowStock: false,
  locations: [
    { locationId: 'shop', location: 'Shop', quantity: 2 },
    { locationId: 'store', location: 'Store', quantity: 1 },
  ],
}

const material: Material = {
  id: 'm-1',
  name: 'Japanese Cotton',
  sku: 'JC-100',
  unit: 'meters',
  family: null,
  juniorPrice: null,
  normalPrice: null,
  largePrice: null,
  locations: [{ locationId: 'shop', location: 'Shop', quantity: 8 }],
}

function placed<T>(result: ScannedLines<T> | ScanUnavailable) {
  if (result.outcome === 'unavailable') throw new Error('Not placed')
  return result
}
const scanProduct = (...args: Parameters<typeof addScannedProduct>) =>
  placed(addScannedProduct(...args))
const scanMaterial = (...args: Parameters<typeof addScannedMaterial>) =>
  placed(addScannedMaterial(...args))
const at = (branchId: string, quantity: number, productId = 'p-1') => ({
  ...createEmptyProductLine(branchId),
  productId,
  quantity,
  unitPrice: 12.5,
})

describe('addScannedProduct', () => {
  it('appends a line priced from the catalog', () => {
    const result = scanProduct([], product)

    expect(result.outcome).toBe('added')
    expect(result.index).toBe(0)
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0]).toMatchObject({
      productId: 'p-1',
      quantity: 1,
      unitPrice: 12.5,
    })
  })

  it('counts another unit when the product is scanned again', () => {
    const first = scanProduct([], product).lines
    const result = scanProduct(first, product)

    expect(result.outcome).toBe('merged')
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0].quantity).toBe(2)
    // The same key keeps the line's block (and anything typed in it) mounted.
    expect(result.lines[0].key).toBe(first[0].key)
  })

  it('fills a blank line before appending, under a new key', () => {
    const blank = createEmptyProductLine()
    const other = { ...createEmptyProductLine(), productId: 'p-2' }
    const result = scanProduct([other, blank], product)

    expect(result.index).toBe(1)
    expect(result.lines).toHaveLength(2)
    expect(result.lines[1].productId).toBe('p-1')
    expect(result.lines[1].key).not.toBe(blank.key)
  })

  it('restarts the count from one when the quantity was cleared', () => {
    const line = {
      ...createEmptyProductLine(),
      productId: 'p-1',
      quantity: '' as const,
    }

    expect(scanProduct([line], product).lines[0].quantity).toBe(1)
  })

  it('sells from the previous line’s location, else the default, if stocked', () => {
    const options = { defaultLocationId: 'shop' }
    const branch = (lines: InvoiceProductDraft[]) =>
      scanProduct(lines, product, options).lines.at(-1)?.branchId

    expect(branch([at('store', 1, 'p-2')])).toBe('store')
    expect(branch([at('elsewhere', 1, 'p-2')])).toBe('shop')
    expect(scanProduct([], product).lines[0].branchId).toBe('')
    expect(
      scanProduct([], product, { defaultLocationId: 'elsewhere' }).lines[0]
        .branchId,
    ).toBe('')
  })

  it('counts the repeat on the line whose location still has one', () => {
    const result = scanProduct([at('shop', 1), at('store', 1)], product)

    expect(result.index).toBe(0)
    expect(result.lines.map((line) => line.quantity)).toEqual([2, 1])
  })

  it('starts a line elsewhere, at the same price, once a location runs out', () => {
    const line = { ...at('shop', 2), unitPrice: 10 }
    const result = scanProduct([line], product, { defaultLocationId: 'store' })

    expect(result.outcome).toBe('added')
    expect(result.lines[1]).toMatchObject({
      branchId: 'store',
      quantity: 1,
      unitPrice: 10,
    })
  })

  it('refuses a product with nothing left to sell', () => {
    expect(addScannedProduct([], { ...product, locations: [] })).toEqual({
      outcome: 'unavailable',
      stock: 0,
    })
    expect(addScannedProduct([at('shop', 2), at('store', 1)], product)).toEqual(
      { outcome: 'unavailable', stock: 3 },
    )
  })

  it('counts stock an edited invoice already holds', () => {
    const saved = at('shop', 2)
    const soldOut = { ...product, locations: [] }

    expect(addScannedProduct([saved], soldOut, { held: [saved] }).outcome).toBe(
      'unavailable',
    )
    expect(
      scanProduct([{ ...saved, quantity: 1 }], soldOut, { held: [saved] })
        .lines[0].quantity,
    ).toBe(2)
  })
})

describe('addScannedMaterial', () => {
  it('refuses a fabric that is out of stock', () => {
    expect(addScannedMaterial([], { ...material, locations: [] }).outcome).toBe(
      'unavailable',
    )
  })

  it('adds a line for the fabric without a price', () => {
    const result = scanMaterial([], material)

    expect(result.outcome).toBe('added')
    expect(result.lines[0]).toMatchObject({
      materialId: 'm-1',
      branchId: '',
      unitPrice: '',
    })
  })

  it('does not add a length when the fabric is scanned again', () => {
    const first = scanMaterial([], material).lines
    const result = scanMaterial(first, material)

    expect(result.outcome).toBe('merged')
    expect(result.lines).toEqual(first)
  })

  it('fills a blank line first', () => {
    const blank = createEmptyMaterialLine()
    const result = scanMaterial([blank], material)

    expect(result.lines).toHaveLength(1)
    expect(result.lines[0].materialId).toBe('m-1')
  })
})
