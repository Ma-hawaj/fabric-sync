import { describe, expect, it } from 'vitest'
import type { Product } from '@/features/products/types/product'
import type { Material } from '../types/materials'
import {
  createEmptyMaterialLine,
  createEmptyProductLine,
} from '../types/invoice-form'
import { addScannedMaterial, addScannedProduct } from './scan-lines'

const product: Product = {
  id: 'p-1',
  name: 'Cufflinks',
  sku: 'CL-1',
  unitPrice: 12.5,
  isActive: true,
  locations: [],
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
  locations: [],
}

describe('addScannedProduct', () => {
  it('appends a line priced from the catalog', () => {
    const result = addScannedProduct([], product)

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
    const first = addScannedProduct([], product).lines
    const result = addScannedProduct(first, product)

    expect(result.outcome).toBe('merged')
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0].quantity).toBe(2)
    // The same key keeps the line's block (and anything typed in it) mounted.
    expect(result.lines[0].key).toBe(first[0].key)
  })

  it('fills a blank line before appending, under a new key', () => {
    const blank = createEmptyProductLine()
    const other = { ...createEmptyProductLine(), productId: 'p-2' }
    const result = addScannedProduct([other, blank], product)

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

    expect(addScannedProduct([line], product).lines[0].quantity).toBe(1)
  })
})

describe('addScannedMaterial', () => {
  it('adds a line for the fabric without a price', () => {
    const result = addScannedMaterial([], material)

    expect(result.outcome).toBe('added')
    expect(result.lines[0]).toMatchObject({
      materialId: 'm-1',
      branchId: '',
      unitPrice: '',
    })
  })

  it('does not add a length when the fabric is scanned again', () => {
    const first = addScannedMaterial([], material).lines
    const result = addScannedMaterial(first, material)

    expect(result.outcome).toBe('merged')
    expect(result.lines).toEqual(first)
  })

  it('fills a blank line first', () => {
    const blank = createEmptyMaterialLine()
    const result = addScannedMaterial([blank], material)

    expect(result.lines).toHaveLength(1)
    expect(result.lines[0].materialId).toBe('m-1')
  })
})
