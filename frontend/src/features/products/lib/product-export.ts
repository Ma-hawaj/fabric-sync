import type { ExportSheet, SheetColumn } from '@/lib/sheet-export'
import {
  stockCells,
  stockColumns,
  stockLocations,
} from '@/features/stock/lib/stock-export'
import type { Product } from '../types/product'

/** The products as a sheet: one row each, low-stock rows tinted in Excel. */
export function productExportSheet(products: Product[]): ExportSheet {
  const locations = stockLocations(products)

  const columns: SheetColumn[] = [
    { header: 'Product', kind: 'text' },
    { header: 'SKU', kind: 'text' },
    { header: 'Unit price', kind: 'money' },
    { header: 'Status', kind: 'text' },
    ...stockColumns(locations),
  ]

  const rows = products.map((product) => [
    product.name,
    product.sku,
    product.unitPrice,
    product.isActive ? 'Active' : 'Inactive',
    ...stockCells(product, locations),
  ])

  return {
    name: 'Products',
    columns,
    rows,
    highlight: products.map((product) => product.lowStock),
  }
}
