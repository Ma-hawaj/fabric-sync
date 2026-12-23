import { useQuery } from '@tanstack/react-query'
import type { ListResponse } from '@/hooks/use-list-query'
import type { Product } from '@/features/products/types/product'
import { apiClient } from '@/lib/api'

/** These products by id, with their stock at every location. */
export function useProductsStock(productIds: string[]) {
  const ids = [...new Set(productIds)].sort()
  return useQuery({
    // Under `products`, so whatever moves stock refreshes it too.
    queryKey: ['products', 'by-id', ids.join(',')],
    enabled: ids.length > 0,
    queryFn: async (): Promise<Map<string, Product>> => {
      const filters = JSON.stringify([
        { id: 'id', value: ids, variant: 'multiSelect', operator: 'inArray' },
      ])
      const response = await apiClient.get<ListResponse<Product>>(
        `/products?${new URLSearchParams({ filters })}`,
      )
      return new Map(response.data.data.map((product) => [product.id, product]))
    },
    staleTime: 1000 * 60 * 5, // 5 minutes
  })
}
