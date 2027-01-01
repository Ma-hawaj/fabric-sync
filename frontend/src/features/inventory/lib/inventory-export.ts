import { FILTERS_KEY, JOIN_OPERATOR_KEY } from '@/lib/list-params'
import { pickedColumnsSheet } from '@/lib/export-columns'
import type { ExportColumn, ExportColumnOption } from '@/lib/export-columns'
import type { ExportSheet } from '@/lib/sheet-export'
import {
  STOCK_EXPORT_OPTIONS,
  stockExportColumns,
  stockLocations,
} from '@/features/stock/lib/stock-export'
import type { Material, MaterialGroup } from '../types/inventory'

/**
 * The inventory table's filters, as a `/materials` request that checks them
 * against each colour rather than its whole family, or `null` when nothing is
 * filtered. `/material-groups` matches a family when any of its colours
 * does (one low colour makes the family low), so a filtered export re-asks
 * per colour. The name search reads family name, colour name and SKU on both
 * lists — `searchText` is the colour-level spelling of the groups' `name`.
 */
export function colourFilterRequest(
  request: URLSearchParams,
): URLSearchParams | null {
  const raw = request.get(FILTERS_KEY)
  if (!raw) return null
  const filters = JSON.parse(raw) as { id: string }[]
  if (filters.length === 0) return null
  const colourRequest = new URLSearchParams()
  colourRequest.set(
    FILTERS_KEY,
    JSON.stringify(
      filters.map((filter) =>
        filter.id === 'name' ? { ...filter, id: 'searchText' } : filter,
      ),
    ),
  )
  const join = request.get(JOIN_OPERATOR_KEY)
  if (join) colourRequest.set(JOIN_OPERATOR_KEY, join)
  return colourRequest
}

/**
 * `groups` cut down to the colours (and ungrouped materials) in `matching`,
 * keeping the table's order. A family left with no colours is dropped.
 */
export function keepMatching(
  groups: MaterialGroup[],
  matching: ReadonlySet<string>,
): MaterialGroup[] {
  return groups.flatMap((group) => {
    if (group.kind !== 'family') return matching.has(group.id) ? [group] : []
    const colours = group.colours.filter((colour) => matching.has(colour.id))
    return colours.length > 0 ? [{ ...group, colours }] : []
  })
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

const COLUMNS: ExportColumn<Material>[] = [
  {
    id: 'family',
    header: 'Family',
    group: 'Material',
    tableColumn: 'name',
    kind: 'text',
    value: (material) => material.family,
  },
  {
    id: 'name',
    header: 'Material',
    group: 'Material',
    kind: 'text',
    value: (material) => material.name,
  },
  {
    id: 'sku',
    header: 'SKU',
    group: 'Material',
    kind: 'text',
    value: (material) => material.sku,
  },
  {
    id: 'unit',
    header: 'Unit',
    group: 'Material',
    tableColumn: 'totalQuantity',
    kind: 'text',
    value: (material) => material.unit,
  },
  {
    id: 'juniorPrice',
    header: 'Junior price',
    group: 'Price',
    tableColumn: 'normalPrice',
    kind: 'money',
    value: (material) => material.juniorPrice,
  },
  {
    id: 'normalPrice',
    header: 'Normal price',
    group: 'Price',
    kind: 'money',
    value: (material) => material.normalPrice,
  },
  {
    id: 'largePrice',
    header: 'Large price',
    group: 'Price',
    tableColumn: 'normalPrice',
    kind: 'money',
    value: (material) => material.largePrice,
  },
  {
    id: 'ownPrice',
    header: 'Own price',
    group: 'Price',
    tableColumn: 'normalPrice',
    kind: 'boolean',
    value: (material) =>
      // Only a family colour can override; blank for an ungrouped material.
      material.familyId ? material.priceOverridden : null,
  },
]

/** What the inventory export offers, in file order. */
export const INVENTORY_EXPORT_COLUMNS: ExportColumnOption[] = [
  ...COLUMNS,
  ...STOCK_EXPORT_OPTIONS,
]

/**
 * The inventory as a sheet: one row per colour or ungrouped material. Prices
 * are the effective ones the table shows; "Own price" tells a colour priced
 * apart from its family. Low-stock rows are tinted in Excel.
 */
export function inventoryExportSheet(
  groups: MaterialGroup[],
  picked: string[],
): ExportSheet {
  const materials = exportMaterials(groups)
  return {
    ...pickedColumnsSheet(
      'Inventory',
      [...COLUMNS, ...stockExportColumns(stockLocations(materials))],
      picked,
      materials,
      undefined,
    ),
    highlight: materials.map((material) => material.lowStock),
  }
}
