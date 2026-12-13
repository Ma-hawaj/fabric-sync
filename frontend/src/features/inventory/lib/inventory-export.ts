import type { ExportSheet, SheetColumn } from '@/lib/sheet-export'
import {
  stockCells,
  stockColumns,
  stockLocations,
} from '@/features/stock/lib/stock-export'
import type { Material, MaterialGroup } from '../types/inventory'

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
 * The inventory as a sheet: one row per colour or ungrouped material. Prices
 * are the effective ones the table shows; "Own price" tells a colour priced
 * apart from its family. Low-stock rows are tinted in Excel.
 */
export function inventoryExportSheet(groups: MaterialGroup[]): ExportSheet {
  const materials = exportMaterials(groups)
  const locations = stockLocations(materials)

  const columns: SheetColumn[] = [
    { header: 'Family', kind: 'text' },
    { header: 'Material', kind: 'text' },
    { header: 'SKU', kind: 'text' },
    { header: 'Unit', kind: 'text' },
    { header: 'Junior price', kind: 'money' },
    { header: 'Normal price', kind: 'money' },
    { header: 'Large price', kind: 'money' },
    { header: 'Own price', kind: 'boolean' },
    ...stockColumns(locations),
  ]

  const rows = materials.map((material) => [
    material.family,
    material.name,
    material.sku,
    material.unit,
    material.juniorPrice,
    material.normalPrice,
    material.largePrice,
    // Only a family colour can override; blank for an ungrouped material.
    material.familyId ? material.priceOverridden : null,
    ...stockCells(material, locations),
  ])

  return {
    name: 'Inventory',
    columns,
    rows,
    highlight: materials.map((material) => material.lowStock),
  }
}
