import type { Product, ProductLocationStock } from './product'

/**
 * Shape of GET /product-groups — one row per product family (its sizes
 * nested) or per product outside any family, paged by family.
 */
export interface ProductGroup {
  id: string
  kind: 'family' | 'product'
  name: string
  sku: string | null
  /** The family's own id on a family row. */
  familyId: string | null
  /** A family's price, or an ungrouped product's own. */
  unitPrice: number
  variantCount: number
  overrideCount: number
  isActive: boolean
  totalQuantity: number
  lowStockCount: number
  lowStock: boolean
  locations: ProductLocationStock[]
  /** A family's sizes; empty on a product row. */
  variants: Product[]
}

export type ProductRow =
  | { kind: 'family'; id: string; group: ProductGroup; variants: ProductRow[] }
  | { kind: 'product'; id: string; product: Product }
