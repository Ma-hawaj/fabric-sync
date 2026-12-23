import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { invalidateStock } from '@/features/stock/hooks/invalidate-stock'
import { invalidateProductCatalog } from './invalidate-product-catalog'
import type { Product } from '../types/product'

export interface AddProductStockInput {
  productId: string
  entries: { locationId: string; quantity: number }[]
}

// Additive: each quantity goes on top of what the location already holds.
async function addStock({
  productId,
  entries,
}: AddProductStockInput): Promise<Product> {
  const response = await apiClient.post<Product>(
    `/products/${productId}/stock`,
    { entries },
  )
  return response.data
}

export function useAddProductStock() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: addStock,
    onSuccess: () => {
      // The catalog keys cover the product pickers, which show stock too.
      invalidateProductCatalog(queryClient)
      invalidateStock(queryClient)
    },
  })
}
