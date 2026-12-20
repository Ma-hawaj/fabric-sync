/** Shape of GET /product-families — the sizes or colours of one product. */
export interface ProductFamily {
  id: string
  name: string
  /** What every variant sells at unless it has its own price. */
  unitPrice: number
  variantCount: number
  /** Variants carrying their own price instead. */
  overrideCount: number
  activeVariantCount: number
  totalQuantity: number
}
