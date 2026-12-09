import { describe, expect, it } from 'vitest'
import type { ColumnDef } from '@tanstack/react-table'

import {
  buildFilterParsers,
  toApiSearchParams,
  toColumnFilters,
  toFilterDsl,
} from './list-params'

interface Row {
  name: string
  status: string
  totalPrice: number
  invoiceDate: Date
  itemCount: number
  active: boolean
}

const columns: ColumnDef<Row>[] = [
  {
    id: 'name',
    enableColumnFilter: true,
    meta: { label: 'Name', variant: 'text' },
  },
  {
    id: 'status',
    enableColumnFilter: true,
    meta: {
      label: 'Status',
      variant: 'multiSelect',
      options: [
        { label: 'Paid', value: 'paid' },
        { label: 'Unpaid', value: 'unpaid' },
      ],
    },
  },
  {
    id: 'totalPrice',
    enableColumnFilter: true,
    meta: { label: 'Total', variant: 'range' },
  },
  {
    id: 'invoiceDate',
    enableColumnFilter: true,
    meta: { label: 'Date', variant: 'dateRange' },
  },
  {
    id: 'itemCount',
    enableColumnFilter: true,
    meta: { label: 'Items', variant: 'number' },
  },
  {
    id: 'active',
    enableColumnFilter: true,
    meta: { label: 'Active', variant: 'boolean' },
  },
  { id: 'actions' },
]

function dsl(id: string, value: unknown) {
  return toFilterDsl(columns, [{ id, value }])[0]
}

describe('toFilterDsl', () => {
  it('derives the operator each control implies', () => {
    expect(dsl('name', 'ali').operator).toBe('iLike')
    expect(dsl('status', ['paid']).operator).toBe('inArray')
    expect(dsl('itemCount', '3').operator).toBe('eq')
    expect(dsl('active', 'true').operator).toBe('eq')
    expect(dsl('totalPrice', [10, 500]).operator).toBe('isBetween')
    expect(dsl('invoiceDate', [1, 2]).operator).toBe('isBetween')
  })

  it('treats a single value from a range control as an exact match', () => {
    // The date filter emits one day when a single day is picked.
    expect(dsl('invoiceDate', '2026-07-30').operator).toBe('eq')
    expect(dsl('totalPrice', 42).operator).toBe('eq')
  })

  it('carries the column variant through so the server can validate it', () => {
    expect(dsl('name', 'ali').variant).toBe('text')
    expect(dsl('status', ['paid']).variant).toBe('multiSelect')
    expect(dsl('totalPrice', [10, 500]).variant).toBe('range')
  })

  it('serializes every value as a string, including numbers', () => {
    expect(dsl('itemCount', 3).value).toBe('3')
    expect(dsl('totalPrice', [10, 500]).value).toEqual(['10', '500'])
  })

  it('sends dates as calendar days, not instants', () => {
    expect(dsl('invoiceDate', '2026-07-30').value).toBe('2026-07-30')
    expect(dsl('invoiceDate', ['2026-07-01', '']).value).toEqual([
      '2026-07-01',
      '',
    ])
  })

  it("turns an old URL's timestamps into the local day they were picked on", () => {
    // Local midnight, as the date controls used to write it. In a UTC+3
    // browser this instant is still the previous day in UTC.
    const midnight = new Date(2026, 6, 30).getTime()
    expect(dsl('invoiceDate', midnight).value).toBe('2026-07-30')
    expect(dsl('invoiceDate', String(midnight)).value).toBe('2026-07-30')
    expect(
      dsl('invoiceDate', [String(midnight), new Date(2026, 7, 2).getTime()])
        .value,
    ).toEqual(['2026-07-30', '2026-08-02'])
  })

  it('passes an unreadable date on for the server to reject', () => {
    expect(dsl('invoiceDate', 'yesterday').value).toBe('yesterday')
  })

  it('keeps an unset side of a range as a blank rather than dropping it', () => {
    // Position matters: the server reads the pair as [lower, upper].
    expect(dsl('totalPrice', [undefined, 500]).value).toEqual(['', '500'])
    expect(dsl('totalPrice', [10, null]).value).toEqual(['10', ''])
  })

  it('drops filters with nothing selected', () => {
    expect(toFilterDsl(columns, [{ id: 'name', value: '' }])).toHaveLength(0)
    expect(toFilterDsl(columns, [{ id: 'status', value: [] }])).toHaveLength(0)
  })

  it('ignores a filter on a column that declares no variant', () => {
    expect(toFilterDsl(columns, [{ id: 'actions', value: 'x' }])).toHaveLength(
      0,
    )
    expect(toFilterDsl(columns, [{ id: 'nope', value: 'x' }])).toHaveLength(0)
  })
})

describe('toApiSearchParams', () => {
  const base = { page: 2, perPage: 20, sorting: [], filters: [] }

  it('always carries the page and page size', () => {
    const search = toApiSearchParams(base)

    expect(search.get('page')).toBe('2')
    expect(search.get('perPage')).toBe('20')
    expect(search.get('sort')).toBeNull()
    expect(search.get('filters')).toBeNull()
  })

  it('serializes sorting as the JSON the backend parses', () => {
    const search = toApiSearchParams({
      ...base,
      sorting: [{ id: 'name', desc: true }],
    })

    expect(JSON.parse(search.get('sort') ?? '')).toEqual([
      { id: 'name', desc: true },
    ])
  })

  it('serializes filters without the frontend-only filterId', () => {
    const search = toApiSearchParams({
      ...base,
      filters: toFilterDsl(columns, [{ id: 'name', value: 'ali' }]),
    })

    expect(JSON.parse(search.get('filters') ?? '')).toEqual([
      { id: 'name', value: 'ali', variant: 'text', operator: 'iLike' },
    ])
  })

  it('sends the join operator only when it is not the default', () => {
    const filters = toFilterDsl(columns, [{ id: 'name', value: 'ali' }])

    expect(
      toApiSearchParams({ ...base, filters, joinOperator: 'and' }).get(
        'joinOperator',
      ),
    ).toBeNull()
    expect(
      toApiSearchParams({ ...base, filters, joinOperator: 'or' }).get(
        'joinOperator',
      ),
    ).toBe('or')
  })
})

describe('toColumnFilters', () => {
  it('reads values back off the URL untouched', () => {
    // An earlier version split on punctuation, turning one search into two.
    expect(toColumnFilters({ name: 'John Smith' })).toEqual([
      { id: 'name', value: 'John Smith' },
    ])
    expect(toColumnFilters({ status: ['paid', 'unpaid'] })).toEqual([
      { id: 'status', value: ['paid', 'unpaid'] },
    ])
  })

  it('skips keys the URL does not carry', () => {
    expect(toColumnFilters({ name: null, status: null })).toHaveLength(0)
    expect(toColumnFilters({ name: '' })).toHaveLength(0)
  })
})

describe('buildFilterParsers', () => {
  it('covers every filterable column and nothing else', () => {
    const parsers = buildFilterParsers(columns)

    expect(Object.keys(parsers).sort()).toEqual([
      'active',
      'invoiceDate',
      'itemCount',
      'name',
      'status',
      'totalPrice',
    ])
  })

  it('parses multi-selects and ranges as lists and other variants as scalars', () => {
    const parsers = buildFilterParsers(columns)

    expect(parsers.status.parse('paid,unpaid')).toEqual(['paid', 'unpaid'])
    expect(parsers.totalPrice.parse('10,500')).toEqual(['10', '500'])
    expect(parsers.invoiceDate.parse('1,2')).toEqual(['1', '2'])
    expect(parsers.name.parse('John Smith')).toBe('John Smith')
    expect(parsers.itemCount.parse('3')).toBe('3')
  })

  it('uses variants even when scalar columns have options or lists do not', () => {
    const parsers = buildFilterParsers<Row>([
      {
        id: 'status',
        enableColumnFilter: true,
        meta: {
          label: 'Status',
          variant: 'select',
          options: [{ label: 'Paid', value: 'paid' }],
        },
      },
      {
        id: 'totalPrice',
        enableColumnFilter: true,
        meta: { label: 'Total', variant: 'range' },
      },
    ])

    expect(parsers.status.parse('paid,unpaid')).toBe('paid,unpaid')
    expect(parsers.totalPrice.parse('10,500')).toEqual(['10', '500'])
  })

  it('keys accessor-based columns by their accessor, matching TanStack ids', () => {
    // TanStack derives a column's id from `accessorKey` at table-build time and
    // never writes it back onto the raw def. The URL parsers and the request
    // DSL have only the raw defs, so they must re-derive the id the same way or
    // every accessor column collapses onto one '' key and filters never write.
    const accessorColumns: ColumnDef<Row>[] = [
      {
        accessorKey: 'name',
        enableColumnFilter: true,
        meta: { label: 'Name', variant: 'text' },
      },
      {
        accessorKey: 'totalPrice',
        enableColumnFilter: true,
        meta: { label: 'Total', variant: 'range' },
      },
      { accessorKey: 'actions' },
    ]

    const parsers = buildFilterParsers(accessorColumns)
    expect(Object.keys(parsers).sort()).toEqual(['name', 'totalPrice'])

    const filters = toFilterDsl(accessorColumns, [{ id: 'name', value: 'ali' }])
    expect(filters).toEqual([
      {
        id: 'name',
        value: 'ali',
        variant: 'text',
        operator: 'iLike',
        filterId: 'name',
      },
    ])
  })
})
