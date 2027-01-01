import type { ExportColumn, ExportColumnOption } from '@/lib/export-columns'

/** A material's or product's stock at one location, as the lists return it. */
interface LocationStock {
  locationId: string
  location: string
  quantity: number
  lowStock?: boolean
}

interface Stocked {
  locations: LocationStock[]
}

export interface ExportLocation {
  id: string
  name: string
}

/** Every location holding a stock row for any of `items`, by name. */
export function stockLocations(items: Stocked[]): ExportLocation[] {
  const byId = new Map<string, string>()
  for (const item of items) {
    for (const stock of item.locations) {
      byId.set(stock.locationId, stock.location)
    }
  }
  return [...byId]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

type StockedItem = Stocked & { lowStock: boolean }

const TOTALS: ExportColumn<StockedItem>[] = [
  {
    id: 'totalQuantity',
    header: 'Total quantity',
    group: 'Stock',
    kind: 'number',
    // Rounded so float sums of decimal metres don't print 12.300000000000001.
    value: (item) =>
      Math.round(
        item.locations.reduce((sum, entry) => sum + entry.quantity, 0) * 100,
      ) / 100,
  },
  {
    id: 'lowStock',
    header: 'Low stock',
    group: 'Stock',
    kind: 'boolean',
    value: (item) => item.lowStock,
  },
  {
    id: 'lowAt',
    header: 'Low at',
    group: 'Stock',
    tableColumn: 'lowStock',
    kind: 'text',
    value: (item) =>
      item.locations
        .filter((entry) => entry.lowStock)
        .map((entry) => entry.location)
        .join('; '),
  },
]

/** The stock choices in the export dialog; every location is one choice. */
export const STOCK_EXPORT_OPTIONS: ExportColumnOption[] = [
  { id: 'locations', header: 'Quantity by location', group: 'Stock' },
  ...TOTALS,
]

/**
 * The stock part of an export: a quantity column per location (so the sheet
 * sums and pivots without parsing; blank where an item has no stock row), the
 * total, the low-stock flag and where.
 */
export function stockExportColumns(
  locations: ExportLocation[],
): ExportColumn<StockedItem>[] {
  return [
    ...locations.map(({ id, name }): ExportColumn<StockedItem> => ({
      id: 'locations',
      header: name,
      group: 'Stock',
      kind: 'number',
      value: (item) =>
        item.locations.find((entry) => entry.locationId === id)?.quantity,
    })),
    ...TOTALS,
  ]
}
