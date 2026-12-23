import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { invalidateProductCatalog } from './invalidate-product-catalog'
import type { Product } from '../types/product'

// PATCH accepts any subset of the fields, so this serves both the edit form
// (which sends all of them) and the list page's activate/deactivate action
// (which sends only `isActive`). It never touches stock — see use-add-stock.ts.
export interface UpdateProductInput {
  id: string
  name?: string
  sku?: string | null
  unitPrice?: number
  isActive?: boolean
  familyId?: string
  removeFromFamily?: boolean
  followFamilyPrice?: boolean
}

async function updateProduct({
  id,
  ...changes
}: UpdateProductInput): Promise<Product> {
  const response = await apiClient.patch<Product>(`/products/${id}`, changes)
  return response.data
}

export function useUpdateProduct() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: updateProduct,
    onSuccess: () => {
      // The cache holds one entry per page-and-filter combination now, and
      // each holds an envelope rather than a bare array, so there is no
      // single list to splice into. Prefix matching refreshes them all.
      invalidateProductCatalog(queryClient)
    },
  })
}
