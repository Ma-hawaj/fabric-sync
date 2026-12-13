import { useListExport } from '@/hooks/use-list-export'
import { productExportSheet } from '../lib/product-export'
import type { Product } from '../types/product'

/** The products table's export: every product its filters match. */
export function useExportProducts() {
  return useListExport<Product>({
    endpoint: '/products',
    filename: 'products',
    toSheet: productExportSheet,
  })
}
