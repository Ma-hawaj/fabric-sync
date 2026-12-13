import type { CsvCell } from '@/lib/csv'
import type { Material, MaterialGroup } from '../types/inventory'

interface ExportLocation {
  id: string
  name: string
}

/** Every location holding any stock of the exported materials, by name. */
function exportLocations(materials: Material[]): ExportLocation[] {
  const byId = new Map<string, string>()
  for (const material of materials) {
    for (const stock of material.locations) {
      byId.set(stock.locationId, stock.location)
    }
  }
  return [...byId]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The groups' materials in table order: a family's colours, then the next row. */
export function exportMaterials(groups: MaterialGroup[]): Material[] {
  return groups.flatMap((group) =>
    group.kind === 'family'
      ? group.colours
      : [
          {
            id: group.id,
            name: group.name,
            sku: group.sku,
            unit: group.unit ?? '',
            familyId: null,
            family: null,
            juniorPrice: group.juniorPrice,
            normalPrice: group.normalPrice,
            largePrice: group.largePrice,
            priceOverridden: false,
            lowStock: group.lowStock,
            locations: group.locations,
          },
        ],
  )
}

/**
 * The inventory as a sheet: one row per colour or ungrouped material, with a
 * quantity column per location (blank where it has no stock row) so the file
 * can be summed and pivoted without parsing. Prices are the effective ones
 * the table shows; "Own price" tells a colour priced apart from its family.
 */
export function inventoryExportRows(groups: MaterialGroup[]): CsvCell[][] {
  const materials = exportMaterials(groups)
  const locations = exportLocations(materials)

  const header: CsvCell[] = [
    'Family',
    'Material',
    'SKU',
    'Unit',
    'Junior price',
    'Normal price',
    'Large price',
    'Own price',
    ...locations.map((location) => location.name),
    'Total quantity',
    'Low stock',
    'Low at',
  ]

  const rows = materials.map((material): CsvCell[] => {
    const stock = new Map(
      material.locations.map((entry) => [entry.locationId, entry]),
    )
    const total = material.locations.reduce(
      (sum, entry) => sum + entry.quantity,
      0,
    )
    const lowAt = material.locations
      .filter((entry) => entry.lowStock)
      .map((entry) => entry.location)

    return [
      material.family,
      material.name,
      material.sku,
      material.unit,
      material.juniorPrice,
      material.normalPrice,
      material.largePrice,
      // Only a family colour can override; blank for an ungrouped material.
      material.familyId ? material.priceOverridden : null,
      ...locations.map((location) => stock.get(location.id)?.quantity),
      // Rounded so float sums of decimal metres don't print 12.300000000000001.
      Math.round(total * 100) / 100,
      material.lowStock,
      lowAt.join('; '),
    ]
  })

  return [header, ...rows]
}
