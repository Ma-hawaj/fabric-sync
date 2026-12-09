import type { LabelItem } from '@/components/barcode/print-labels-dialog'
import { CURRENCY } from '@/lib/currency'
import type { Product } from '../types/product'

const priceFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

/** A product's label: name, SKU barcode and its shelf price. */
export function productLabelItem(product: Product): LabelItem {
  return {
    id: product.id,
    name: product.name,
    sku: product.sku,
    detail: priceFormatter.format(product.unitPrice),
  }
}
