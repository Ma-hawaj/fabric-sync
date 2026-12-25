import { fetchListRows, useListExport } from '@/hooks/use-list-export'
import { productExportSheet } from '../lib/product-export'
import { exportedProducts } from '../lib/product-rows'
import type { Product } from '../types/product'
import type { ProductGroup } from '../types/product-group'

/**
 * The products table's export: every product its filters match. The table
 * is grouped by family, so the export asks the same endpoint with the same
 * filters (a size's SKU finds its family, a price filter reads the family's
 * price) and writes each matching family's sizes as rows of their own.
 */
export function useExportProducts() {
  return useListExport<Product>({
    endpoint: '/product-groups',
    filename: 'products',
    toSheet: productExportSheet,
    fetchRows: async (request) =>
      exportedProducts(
        await fetchListRows<ProductGroup>('/product-groups', request),
      ),
  })
}
