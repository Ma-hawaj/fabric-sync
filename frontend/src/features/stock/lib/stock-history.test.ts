import { describe, expect, it } from 'vitest'
import {
  formatChange,
  stockHistorySearch,
  stocktakeHistorySearch,
  withItemScope,
} from './stock-history'

describe('withItemScope', () => {
  it('leaves the request alone without an item', () => {
    const params = new URLSearchParams('page=1&perPage=25')
    expect(withItemScope(params, null)).toBe(params)
  })

  it('sends the item as its own parameter, leaving the table filters as they are', () => {
    const filters = JSON.stringify([
      {
        id: 'reason',
        value: ['sale'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
    ])
    const params = new URLSearchParams({
      page: '1',
      filters,
      joinOperator: 'or',
    })
    const next = withItemScope(params, 'item-1')
    expect(next.get('item')).toBe('item-1')
    expect(next.get('filters')).toBe(filters)
    expect(next.get('joinOperator')).toBe('or')
    // The original request is not mutated.
    expect(params.get('item')).toBeNull()
  })
})

describe('stock history helpers', () => {
  it('links to an item by id and name', () => {
    expect(stockHistorySearch({ id: 'p-1', name: 'Cufflinks' })).toEqual({
      item: 'p-1',
      itemLabel: 'Cufflinks',
    })
  })

  it('signs a change the way staff read it', () => {
    expect(formatChange(5)).toBe('+5')
    expect(formatChange(-2.5)).toBe('−2.5')
    expect(formatChange(0)).toBe('0')
  })

  it('uses URL keys that no movements column filters on', () => {
    const columnIds = [
      'createdAt',
      'itemName',
      'itemKind',
      'location',
      'reason',
      'invoiceReference',
      'actorName',
    ]
    for (const key of Object.keys(stockHistorySearch({ id: 'x', name: 'y' })))
      expect(columnIds.includes(key)).toBe(false)
  })

  it('sends a confirmed stocktake to its movements through the table filters', () => {
    const columnIds = ['reason', 'location']
    const search = stocktakeHistorySearch('Main Store')
    expect(search).toEqual({ reason: 'stocktake', location: 'Main Store' })
    expect(stocktakeHistorySearch('Main,Annex').location).toBe('Main%2CAnnex')
    for (const key of Object.keys(search))
      expect(columnIds.includes(key)).toBe(true)
  })
})
