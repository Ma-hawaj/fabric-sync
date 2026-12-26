import type { LabelItem } from '@/components/barcode/print-labels-dialog'
import { CURRENCY } from '@/lib/currency'
import type { Product } from '../types/product'

const priceFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

/**
 * A product's label: name (with the family, so a size named only "M" can be
 * told apart), SKU barcode and its shelf price.
 */
export function productLabelItem(product: Product): LabelItem {
  const name =
    product.familyName && !product.name.startsWith(product.familyName)
      ? `${product.familyName} · ${product.name}`
      : product.name
  return {
    id: product.id,
    name,
    sku: product.sku,
    detail: priceFormatter.format(product.unitPrice),
  }
}
