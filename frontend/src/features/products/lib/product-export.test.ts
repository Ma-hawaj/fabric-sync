import { describe, expect, it } from 'vitest'
import type { Product } from '../types/product'
import { columnsInTable } from '@/lib/export-columns'
import { getProductColumns } from '../components/product-columns'
import { PRODUCT_EXPORT_COLUMNS, productExportSheet } from './product-export'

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
  const tableIds = getProductColumns([], {} as never).map((column) => column.id)
  // What an untouched table starts the export with.
  const sheet = productExportSheet(
    PRODUCTS,
    columnsInTable(PRODUCT_EXPORT_COLUMNS, tableIds),
  )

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
  it('writes only the picked columns', () => {
    const picked = productExportSheet(PRODUCTS, ['totalQuantity', 'name'])
    expect(picked.columns.map((column) => column.header)).toEqual([
      'Product',
      'Total quantity',
    ])
    expect(picked.rows).toEqual([
      ['Cufflinks', 22],
      ['Ghutra', 0],
    ])
  })

  it("offers a size's family and whether it has its own price", () => {
    const size = {
      ...PRODUCTS[0],
      familyId: 'f1',
      familyName: 'Studs',
      priceOverridden: false,
    }
    expect(
      productExportSheet([size, PRODUCTS[1]], ['familyName', 'ownPrice']).rows,
    ).toEqual([
      ['Studs', false],
      [null, null],
    ])
  })

  it('offers every column of the table that holds data', () => {
    const ids = PRODUCT_EXPORT_COLUMNS.map((column) => column.id)
    expect(tableIds.filter((id) => !ids.includes(id))).toEqual([
      'expand',
      'actions',
    ])
  })
})
