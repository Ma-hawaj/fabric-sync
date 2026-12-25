import { describe, expect, it } from 'vitest'
import { exportedProducts, toProductRows } from './product-rows'
import type { Product } from '../types/product'
import type { ProductGroup } from '../types/product-group'

const size = (id: string, name: string): Product => ({
  id,
  name,
  sku: null,
  unitPrice: 35,
  familyId: 'f1',
  familyName: 'Shemagh',
  priceOverridden: false,
  isActive: true,
  lowStock: false,
  locations: [],
})

const base = {
  sku: null,
  familyId: null,
  unitPrice: 5,
  variantCount: 0,
  overrideCount: 0,
  isActive: true,
  totalQuantity: 0,
  lowStockCount: 0,
  lowStock: false,
  locations: [],
  variants: [],
}

const GROUPS: ProductGroup[] = [
  {
    ...base,
    id: 'f1',
    kind: 'family',
    name: 'Shemagh',
    familyId: 'f1',
    unitPrice: 35,
    variantCount: 2,
    variants: [size('s', 'Shemagh S'), size('m', 'Shemagh M')],
  },
  { ...base, id: 'cap', kind: 'product', name: 'Cap', sku: 'CAP' },
]

describe('toProductRows', () => {
  it('nests a family’s sizes and keeps a lone product as a row', () => {
    const rows = toProductRows(GROUPS)
    expect(rows.map((row) => row.kind)).toEqual(['family', 'product'])
    const family = rows[0]
    expect(
      family.kind === 'family' && family.variants.map((v) => v.id),
    ).toEqual(['s', 'm'])
  })
})

describe('exportedProducts', () => {
  it('writes each family’s sizes, in table order, and lone products as is', () => {
    expect(exportedProducts(GROUPS).map((p) => [p.name, p.sku])).toEqual([
      ['Shemagh S', null],
      ['Shemagh M', null],
      ['Cap', 'CAP'],
    ])
  })
})
