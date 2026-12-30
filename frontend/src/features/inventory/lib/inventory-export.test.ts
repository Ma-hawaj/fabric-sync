import { describe, expect, it } from 'vitest'
import type { Material, MaterialGroup } from '../types/inventory'
import { columnsInTable } from '@/lib/export-columns'
import { getInventoryColumns } from '../components/inventory-columns'
import {
  INVENTORY_EXPORT_COLUMNS,
  colourFilterRequest,
  inventoryExportSheet,
  keepMatching,
} from './inventory-export'

const main = { locationId: 'loc-main', location: 'Main Store' }
const branch = { locationId: 'loc-branch', location: 'Branch' }

function colour(id: string, overrides: Partial<Material>): Material {
  return {
    id,
    name: `Zabrjad ${id}`,
    sku: `ZB-${id}`,
    unit: 'meters',
    familyId: 'fam-1',
    family: 'Zabrjad',
    juniorPrice: 14,
    normalPrice: 20,
    largePrice: 22,
    priceOverridden: false,
    lowStock: false,
    locations: [],
    ...overrides,
  }
}

const GROUPS: MaterialGroup[] = [
  {
    id: 'fam-1',
    kind: 'family',
    name: 'Zabrjad',
    sku: null,
    unit: 'meters',
    familyId: 'fam-1',
    juniorPrice: 14,
    normalPrice: 20,
    largePrice: 22,
    colourCount: 2,
    overrideCount: 1,
    totalQuantity: 0,
    lowStockCount: 1,
    lowStock: true,
    locations: [],
    colours: [
      colour('1', {
        locations: [
          { ...main, quantity: 10.1, lowStock: false },
          { ...branch, quantity: 2.2, lowStock: true },
        ],
        lowStock: true,
      }),
      colour('2', { priceOverridden: true, normalPrice: 25 }),
    ],
  },
  {
    id: 'mat-linen',
    kind: 'material',
    name: 'Italian Linen',
    sku: 'IL-400',
    unit: 'meters',
    familyId: null,
    juniorPrice: 25,
    normalPrice: 35,
    largePrice: 45,
    colourCount: 0,
    overrideCount: 0,
    totalQuantity: 4,
    lowStockCount: 0,
    lowStock: false,
    locations: [{ ...main, quantity: 4, lowStock: false }],
    colours: [],
  },
]

describe('inventoryExportSheet', () => {
  const tableIds = getInventoryColumns([], {} as never).map(
    (column) => column.id,
  )
  // What an untouched table starts the export with.
  const all = columnsInTable(INVENTORY_EXPORT_COLUMNS, tableIds)
  const sheet = inventoryExportSheet(GROUPS, all)

  it('has one quantity column per stocked location, sorted by name', () => {
    expect(sheet.columns.map((column) => column.header)).toEqual([
      'Family',
      'Material',
      'SKU',
      'Unit',
      'Junior price',
      'Normal price',
      'Large price',
      'Own price',
      'Branch',
      'Main Store',
      'Total quantity',
      'Low stock',
      'Low at',
    ])
    expect(sheet.columns[5].kind).toBe('money')
  })

  it('writes one row per colour, then each ungrouped material', () => {
    expect(sheet.rows).toEqual([
      [
        'Zabrjad',
        'Zabrjad 1',
        'ZB-1',
        'meters',
        14,
        20,
        22,
        false,
        2.2,
        10.1,
        12.3,
        true,
        'Branch',
      ],
      [
        'Zabrjad',
        'Zabrjad 2',
        'ZB-2',
        'meters',
        14,
        25,
        22,
        true,
        undefined,
        undefined,
        0,
        false,
        '',
      ],
      [
        null,
        'Italian Linen',
        'IL-400',
        'meters',
        25,
        35,
        45,
        null,
        undefined,
        4,
        4,
        false,
        '',
      ],
    ])
    expect(sheet.highlight).toEqual([true, false, false])
  })

  it('is just a header when nothing matches', () => {
    expect(inventoryExportSheet([], all).rows).toHaveLength(0)
  })
})

describe('picking inventory columns', () => {
  it('keeps the picked ones, every location together', () => {
    const sheet = inventoryExportSheet(GROUPS, ['locations', 'sku'])
    expect(sheet.columns.map((column) => column.header)).toEqual([
      'SKU',
      'Branch',
      'Main Store',
    ])
    expect(sheet.rows[0]).toEqual(['ZB-1', 2.2, 10.1])
  })

  it('follows a price column hidden in the table', () => {
    expect(
      columnsInTable(INVENTORY_EXPORT_COLUMNS, ['name', 'sku', 'lowStock']),
    ).toEqual(['family', 'name', 'sku', 'lowStock', 'lowAt'])
  })

  it('offers every column of the table that holds data', () => {
    const ids = INVENTORY_EXPORT_COLUMNS.map((column) => column.id)
    expect(
      getInventoryColumns([], {} as never)
        .map((column) => column.id)
        .filter((id) => !ids.includes(id)),
    ).toEqual(['expand', 'actions'])
  })
})

describe('colourFilterRequest', () => {
  it('is null when nothing is filtered', () => {
    expect(colourFilterRequest(new URLSearchParams('sort=[]'))).toBeNull()
    expect(colourFilterRequest(new URLSearchParams('filters=[]'))).toBeNull()
  })

  it('keeps the filters and join, searching names per colour, without sort', () => {
    const filters = [
      { id: 'name', value: 'zab', variant: 'text', operator: 'iLike' },
      { id: 'lowStock', value: 'true', variant: 'boolean', operator: 'eq' },
    ]
    const request = new URLSearchParams({
      filters: JSON.stringify(filters),
      joinOperator: 'or',
      sort: JSON.stringify([{ id: 'name', desc: false }]),
    })
    const colourRequest = colourFilterRequest(request)
    expect(JSON.parse(colourRequest?.get('filters') ?? '')).toEqual([
      { ...filters[0], id: 'searchText' },
      filters[1],
    ])
    expect(colourRequest?.get('joinOperator')).toBe('or')
    expect(colourRequest?.has('sort')).toBe(false)
  })
})

describe('keepMatching', () => {
  it('keeps only matching colours and drops a family left empty', () => {
    const kept = keepMatching(GROUPS, new Set(['2', 'mat-linen']))
    expect(kept.map((group) => group.id)).toEqual(['fam-1', 'mat-linen'])
    expect(kept[0].colours.map((c) => c.id)).toEqual(['2'])
    expect(keepMatching(GROUPS, new Set(['mat-linen']))).toHaveLength(1)
  })
})
