import { describe, expect, it } from 'vitest'
import type { Product } from '../types/product'
import { productExportSheet } from './product-export'

const PRODUCTS: Product[] = [
  {
    id: 'p1',
    name: 'Cufflinks',
    sku: 'CL-1',
    unitPrice: 4.5,
    familyId: null,
    familyName: null,
    priceOverridden: true,
    isActive: true,
    lowStock: true,
    locations: [
      { locationId: 'l2', location: 'Seef', quantity: 2, lowStock: true },
      { locationId: 'l1', location: 'Manama', quantity: 20, lowStock: false },
    ],
  },
  {
    id: 'p2',
    name: 'Ghutra',
    sku: null,
    unitPrice: 12,
    familyId: null,
    familyName: null,
    priceOverridden: true,
    isActive: false,
    lowStock: false,
    locations: [],
  },
]

describe('productExportSheet', () => {
  const sheet = productExportSheet(PRODUCTS)

  it('names the product, its price and status, then stock by location', () => {
    expect(sheet.columns.map((column) => column.header)).toEqual([
      'Product',
      'SKU',
      'Unit price',
      'Status',
      'Manama',
      'Seef',
      'Total quantity',
      'Low stock',
      'Low at',
    ])
    expect(sheet.rows).toEqual([
      ['Cufflinks', 'CL-1', 4.5, 'Active', 20, 2, 22, true, 'Seef'],
      ['Ghutra', null, 12, 'Inactive', undefined, undefined, 0, false, ''],
    ])
    expect(sheet.highlight).toEqual([true, false])
  })
})
