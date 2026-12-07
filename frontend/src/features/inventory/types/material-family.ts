// Shape of GET /material-families — a fabric's colours grouped under one
// shared price. A colour follows its family's price unless it has its own.
export interface MaterialFamily {
  id: string
  name: string
  // Null only on a family migrated from colours that had no price.
  juniorPrice: number | null
  normalPrice: number | null
  largePrice: number | null
  colourCount: number
  // Colours carrying their own price instead of the family's.
  overrideCount: number
  totalQuantity: number
}
