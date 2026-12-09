import { describe, expect, it } from 'vitest'
import {
  formatChange,
  stockHistorySearch,
  withItemFilter,
} from './stock-history'

describe('withItemFilter', () => {
  it('leaves the request alone without an item', () => {
    const params = new URLSearchParams('page=1&perPage=25')
    expect(withItemFilter(params, null)).toBe(params)
  })

  it('adds an exact item filter beside the table filters', () => {
    const params = new URLSearchParams({
      page: '1',
      filters: JSON.stringify([
        {
          id: 'reason',
          value: ['sale'],
          variant: 'multiSelect',
          operator: 'inArray',
        },
      ]),
    })
    const next = withItemFilter(params, 'item-1')
    expect(JSON.parse(next.get('filters') ?? '[]')).toEqual([
      {
        id: 'reason',
        value: ['sale'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      { id: 'itemId', value: 'item-1', variant: 'select', operator: 'eq' },
    ])
    // The original request is not mutated.
    expect(JSON.parse(params.get('filters') ?? '[]')).toHaveLength(1)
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
})
