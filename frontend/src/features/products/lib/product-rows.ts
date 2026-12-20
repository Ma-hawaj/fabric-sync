import type { Product } from '../types/product'
import type { ProductFamily } from '../types/product-family'
import type { ProductGroup, ProductRow } from '../types/product-group'

/** A product outside any family, as the product it is. */
export function groupAsProduct(group: ProductGroup): Product {
  return {
    id: group.id,
    name: group.name,
    sku: group.sku,
    unitPrice: group.unitPrice,
    familyId: null,
    familyName: null,
    priceOverridden: true,
    isActive: group.isActive,
    lowStock: group.lowStock,
    locations: group.locations,
  }
}

/** A family row, as the family the edit dialog expects. */
export function groupAsFamily(group: ProductGroup): ProductFamily {
  return {
    id: group.id,
    name: group.name,
    unitPrice: group.unitPrice,
    variantCount: group.variantCount,
    overrideCount: group.overrideCount,
    activeVariantCount: group.variants.filter((v) => v.isActive).length,
    totalQuantity: group.totalQuantity,
  }
}

export function productRow(product: Product): ProductRow {
  return { kind: 'product', id: product.id, product }
}

/** Server rows to table rows: families carry their sizes as sub-rows. */
export function toProductRows(groups: ProductGroup[]): ProductRow[] {
  return groups.map((group) =>
    group.kind === 'family'
      ? {
          kind: 'family',
          id: group.id,
          group,
          variants: group.variants.map(productRow),
        }
      : productRow(groupAsProduct(group)),
  )
}

/** What every column reads, whichever kind of row it is. */
export function rowFields(row: ProductRow) {
  if (row.kind === 'family') {
    const { group } = row
    return {
      name: group.name,
      sku: null as string | null,
      unitPrice: group.unitPrice,
      followsFamily: false,
      isActive: group.isActive,
      locations: group.locations,
      totalQuantity: group.totalQuantity,
      lowStock: group.lowStock,
    }
  }
  const { product } = row
  return {
    name: product.name,
    sku: product.sku,
    unitPrice: product.unitPrice,
    followsFamily: Boolean(product.familyId) && !product.priceOverridden,
    isActive: product.isActive,
    locations: product.locations,
    totalQuantity: product.locations.reduce((sum, l) => sum + l.quantity, 0),
    lowStock: product.lowStock,
  }
}

/** Groups flattened to products, in table order: each family's sizes. */
export function exportedProducts(groups: ProductGroup[]): Product[] {
  return groups.flatMap((group) =>
    group.kind === 'family' ? group.variants : [groupAsProduct(group)],
  )
}
