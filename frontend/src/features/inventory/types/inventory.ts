// Shape of GET /materials — stock is tracked per location (branch).
export interface MaterialLocationStock {
  locationId: string
  location: string
  quantity: number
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
  locations: MaterialLocationStock[]
}
