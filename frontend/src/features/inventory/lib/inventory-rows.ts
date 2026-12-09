import type { MaterialFamily } from '../types/material-family'
import type { InventoryRow, Material, MaterialGroup } from '../types/inventory'

/** A material outside any family, as the material it is. */
export function groupAsMaterial(group: MaterialGroup): Material {
  return {
    id: group.id,
    name: group.name,
    sku: group.sku,
    unit: group.unit ?? 'meters',
    familyId: null,
    family: null,
    juniorPrice: group.juniorPrice,
    normalPrice: group.normalPrice,
    largePrice: group.largePrice,
    priceOverridden: false,
    lowStock: group.lowStock,
    locations: group.locations,
  }
}

/** A family row, as the family the edit form expects. */
export function groupAsFamily(group: MaterialGroup): MaterialFamily {
  return {
    id: group.id,
    name: group.name,
    juniorPrice: group.juniorPrice,
    normalPrice: group.normalPrice,
    largePrice: group.largePrice,
    colourCount: group.colourCount,
    overrideCount: group.overrideCount,
    totalQuantity: group.totalQuantity,
  }
}

export function materialRow(material: Material): InventoryRow {
  return { kind: 'material', id: material.id, material }
}

/** Server rows to table rows: families carry their colours as sub-rows. */
export function toInventoryRows(groups: MaterialGroup[]): InventoryRow[] {
  return groups.map((group) =>
    group.kind === 'family'
      ? {
          kind: 'family',
          id: group.id,
          group,
          colours: group.colours.map(materialRow),
        }
      : materialRow(groupAsMaterial(group)),
  )
}

/** What every column reads, whichever kind of row it is. */
export function rowFields(row: InventoryRow) {
  if (row.kind === 'family') {
    const { group } = row
    return {
      name: group.name,
      sku: null,
      unit: group.unit,
      prices: group,
      priceOverridden: false,
      locations: group.locations,
      totalQuantity: group.totalQuantity,
      lowStock: group.lowStock,
      lowStockCount: group.lowStockCount,
    }
  }
  const { material } = row
  return {
    name: material.name,
    sku: material.sku,
    unit: material.unit,
    prices: material,
    priceOverridden: material.priceOverridden,
    locations: material.locations,
    totalQuantity: material.locations.reduce((sum, l) => sum + l.quantity, 0),
    lowStock: material.lowStock,
    lowStockCount: material.lowStock ? 1 : 0,
  }
}
