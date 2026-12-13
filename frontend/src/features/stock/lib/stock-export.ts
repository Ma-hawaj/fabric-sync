import type { SheetCell, SheetColumn } from '@/lib/sheet-export'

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

/**
 * The stock part of an export: a quantity column per location (so the sheet
 * sums and pivots without parsing), the total, the low-stock flag and where.
 */
export function stockColumns(locations: ExportLocation[]): SheetColumn[] {
  return [
    ...locations.map((location) => ({
      header: location.name,
      kind: 'number' as const,
    })),
    { header: 'Total quantity', kind: 'number' },
    { header: 'Low stock', kind: 'boolean' },
    { header: 'Low at', kind: 'text' },
  ]
}

/** One item's cells for `stockColumns`; blank where it has no stock row. */
export function stockCells(
  item: Stocked & { lowStock: boolean },
  locations: ExportLocation[],
): SheetCell[] {
  const byLocation = new Map(
    item.locations.map((entry) => [entry.locationId, entry]),
  )
  const total = item.locations.reduce((sum, entry) => sum + entry.quantity, 0)
  return [
    ...locations.map((location) => byLocation.get(location.id)?.quantity),
    // Rounded so float sums of decimal metres don't print 12.300000000000001.
    Math.round(total * 100) / 100,
    item.lowStock,
    item.locations
      .filter((entry) => entry.lowStock)
      .map((entry) => entry.location)
      .join('; '),
  ]
}
