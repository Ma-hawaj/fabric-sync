import { describe, expect, it } from 'vitest'
import type { Product } from '@/features/products/types/product'
import type { Material } from '../types/materials'
import {
  createEmptyCustomer,
  createEmptyMaterialLine,
  createEmptyOrder,
  createEmptyProductLine,
} from '../types/invoice-form'
import type {
  InvoicePackageDraft,
  InvoiceProductDraft,
} from '../types/invoice-form'
import {
  addScannedMaterial,
  addScannedOrder,
  addScannedProduct,
} from './scan-lines'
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
      lineTotal: '',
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

describe('addScannedOrder', () => {
  const scanOrder = (...args: Parameters<typeof addScannedOrder>) => {
    const result = addScannedOrder(...args)
    if (result.outcome === 'unavailable') throw new Error('Not placed')
    return result
  }
  const customer = (...orders: ReturnType<typeof createEmptyOrder>[]) => ({
    ...createEmptyCustomer(),
    orders,
  })
  const cut = () => ({ ...createEmptyOrder(), materialId: 'm-9' })
  const fabrics = (result: ReturnType<typeof scanOrder>) =>
    result.customers.map((item) => item.orders.map((o) => o.materialId))

  it('fills the open order, keeping what staff entered on it', () => {
    const open = { ...createEmptyOrder(), collar: 'round', isUrgent: true }
    const result = scanOrder([customer(createEmptyOrder(), open)], material, {
      activeOrderKey: open.key,
    })

    expect(result).toMatchObject({ outcome: 'filled', orderKey: open.key })
    expect(result.customers[0].orders[1]).toEqual({
      ...open,
      materialId: 'm-1',
    })
    expect(fabrics(result)).toEqual([['', 'm-1']])
  })

  it('fills a waiting order when the open one has its fabric', () => {
    const open = cut()
    const result = scanOrder([customer(open, createEmptyOrder())], material, {
      activeOrderKey: open.key,
    })

    expect(result.outcome).toBe('filled')
    expect(fabrics(result)).toEqual([['m-9', 'm-1']])
  })

  it('adds an order for the open customer when none is waiting', () => {
    const open = cut()
    const result = scanOrder(
      [customer(open), customer(createEmptyOrder())],
      material,
      { activeOrderKey: open.key, designDefaults: { collar: 'round' } },
    )

    expect(result).toMatchObject({ outcome: 'added', customerIndex: 0 })
    expect(fabrics(result)).toEqual([['m-9', 'm-1'], ['']])
    expect(result.customers[0].orders[1].collar).toBe('round')
  })

  it('makes a second order when the same fabric is scanned again', () => {
    const first = scanOrder([customer(createEmptyOrder())], material)
    const second = scanOrder(first.customers, material, {
      activeOrderKey: first.orderKey,
    })

    expect(fabrics(second)).toEqual([['m-1', 'm-1']])
  })

  it("leaves an order in the customer's own fabric alone", () => {
    const own = { ...createEmptyOrder(), materialSource: 'customer' as const }
    const result = scanOrder([customer(own)], material, {
      activeOrderKey: own.key,
    })

    expect(result.outcome).toBe('added')
    expect(result.customers[0].orders[0]).toBe(own)
  })

  it('uses the last customer with no order open, or starts one', () => {
    expect(
      scanOrder([customer(cut()), customer(cut())], material).customerIndex,
    ).toBe(1)
    expect(fabrics(scanOrder([], material))).toEqual([['m-1']])
  })

  it('fills a package thobe only with a fabric the package covers', () => {
    const item = {
      key: 'pkg',
      name: 'Eid Package',
      minFabricPrice: 10,
      maxFabricPrice: 20,
      keptMaterialIds: [],
    } as unknown as InvoicePackageDraft
    const thobe = { ...createEmptyOrder(), packageKey: 'pkg' }
    const options = { activeOrderKey: thobe.key, packages: [item] }

    const inside = scanOrder(
      [customer(thobe)],
      { ...material, normalPrice: 15 },
      options,
    )
    expect(inside).toMatchObject({ outcome: 'filled', orderKey: thobe.key })
    expect(inside.outsidePackage).toBeUndefined()

    const outside = scanOrder(
      [customer(thobe)],
      { ...material, normalPrice: 25 },
      options,
    )
    expect(outside).toMatchObject({
      outcome: 'added',
      outsidePackage: 'Eid Package',
    })
    expect(fabrics(outside)).toEqual([['', 'm-1']])
  })

  it('refuses a fabric with no stock left', () => {
    expect(addScannedOrder([], { ...material, locations: [] }).outcome).toBe(
      'unavailable',
    )
  })
})
