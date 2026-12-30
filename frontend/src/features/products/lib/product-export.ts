import { pickedColumnsSheet } from '@/lib/export-columns'
import type { ExportColumn, ExportColumnOption } from '@/lib/export-columns'
import type { ExportSheet } from '@/lib/sheet-export'
import {
  STOCK_EXPORT_OPTIONS,
  stockExportColumns,
  stockLocations,
} from '@/features/stock/lib/stock-export'
import type { Product } from '../types/product'

const COLUMNS: ExportColumn<Product>[] = [
  {
    id: 'familyName',
    header: 'Family',
    group: 'Product',
    kind: 'text',
    value: (product) => product.familyName,
  },
  {
    id: 'name',
    header: 'Product',
    group: 'Product',
    kind: 'text',
    value: (product) => product.name,
  },
  {
    id: 'sku',
    header: 'SKU',
    group: 'Product',
    kind: 'text',
    value: (product) => product.sku,
  },
  {
    id: 'unitPrice',
    header: 'Unit price',
    group: 'Product',
    kind: 'money',
    value: (product) => product.unitPrice,
  },
  {
    id: 'ownPrice',
    header: 'Own price',
    group: 'Product',
    kind: 'boolean',
    value: (product) =>
      // Only a family size can override; blank for an ungrouped product.
      product.familyId ? product.priceOverridden : null,
  },
  {
    id: 'status',
    header: 'Status',
    group: 'Product',
    kind: 'text',
    value: (product) => (product.isActive ? 'Active' : 'Inactive'),
  },
]

/** What the products export offers, in file order. */
export const PRODUCT_EXPORT_COLUMNS: ExportColumnOption[] = [
  ...COLUMNS,
  ...STOCK_EXPORT_OPTIONS,
]

/** The products as a sheet: one row each, low-stock rows tinted in Excel. */
export function productExportSheet(
  products: Product[],
  picked: string[],
): ExportSheet {
  return {
    ...pickedColumnsSheet(
      'Products',
      [...COLUMNS, ...stockExportColumns(stockLocations(products))],
      picked,
      products,
      undefined,
    ),
    highlight: products.map((product) => product.lowStock),
  }
}
