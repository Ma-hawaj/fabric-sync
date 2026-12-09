import { describe, expect, it } from 'vitest'
import { pickerResponse } from '@/lib/list-fixtures'
import { buildPickerRequestParams } from '@/lib/async-combobox'
import { sellableProductFilters } from './product-block'

const ROWS = [
  { id: 'cap', name: 'Cap', isActive: true, inStockAt: ['store-1'] },
  { id: 'pen', name: 'Pen', isActive: true, inStockAt: ['store-2'] },
  { id: 'bag', name: 'Bag', isActive: true, inStockAt: [] },
  { id: 'old', name: 'Old', isActive: false, inStockAt: ['store-1'] },
]

function offered(branchId: string) {
  const params = buildPickerRequestParams({
    page: 1,
    perPage: 20,
    searchField: 'name',
    filters: sellableProductFilters(branchId),
  })
  return pickerResponse(`/products?${params}`, ROWS).data.map((row) => row.id)
}

describe('sellableProductFilters', () => {
  it('offers only active products in stock at the sold-from location', () => {
    expect(offered('store-1')).toEqual(['cap'])
  })

  it('offers active products in stock anywhere before a location is chosen', () => {
    expect(offered('')).toEqual(['cap', 'pen'])
  })
})
