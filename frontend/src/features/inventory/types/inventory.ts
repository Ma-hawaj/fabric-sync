// Shape of GET /materials — stock is tracked per location (branch).
export interface MaterialLocationStock {
  locationId: string
  location: string
  quantity: number
  // At or below this the colour is low here; null means no level. Family rows'
  // per-location totals carry none (levels are per colour).
  reorderLevel?: number | null
  lowStock?: boolean
}

export interface Material {
  id: string
  name: string
  sku: string | null
  unit: string
  // Fabric family shared by a fabric's colour variants ("Zabrjad 1" and
  // "Zabrjad 2" are both family "Zabrjad"); null for an ungrouped material.
  familyId: string | null
  family: string | null
  // Effective prices: the colour's own when it has one, else its family's.
  juniorPrice: number | null
  normalPrice: number | null
  largePrice: number | null
  // A family colour priced on its own rather than following the family.
  priceOverridden: boolean
  // At or below its reorder level at any location.
  lowStock: boolean
  locations: MaterialLocationStock[]
}

// Shape of GET /material-groups — one row per fabric family (its colours
// nested) or per material outside any family. Paged by family.
export interface MaterialGroup {
  id: string
  kind: 'family' | 'material'
  name: string
  // A material's SKU; null on a family.
  sku: string | null
  // A family's unit only when every colour shares one.
  unit: string | null
  // The family's id on a family row; null on a material row.
  familyId: string | null
  // A family's price, or an ungrouped material's own.
  juniorPrice: number | null
  normalPrice: number | null
  largePrice: number | null
  colourCount: number
  overrideCount: number
  totalQuantity: number
  // Colours at or below a reorder level somewhere (0 or 1 on a material row).
  lowStockCount: number
  lowStock: boolean
  // Per location, summed across a family's colours.
  locations: MaterialLocationStock[]
  colours: Material[]
}

/**
 * One row of the inventory table. A family row expands to its colours, which
 * — like a material outside any family — are plain material rows.
 */
export type InventoryRow =
  | {
      kind: 'family'
      id: string
      group: MaterialGroup
      colours: InventoryRow[]
    }
  | { kind: 'material'; id: string; material: Material }
