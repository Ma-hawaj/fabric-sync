import { useQuery } from '@tanstack/react-query'
import type { ListResponse } from '@/hooks/use-list-query'
import { apiClient } from '@/lib/api'
import type { SoldProduct } from '../types/orders'

async function fetchSoldProduct(itemId: string): Promise<SoldProduct | null> {
  const params = new URLSearchParams({
    page: '1',
    perPage: '1',
    filters: JSON.stringify([
      { id: 'id', value: itemId, variant: 'text', operator: 'eq' },
    ]),
  })
  const { data } = await apiClient.get<ListResponse<SoldProduct>>(
    `/repairs/products?${params.toString()}`,
  )
  return data.data.at(0) ?? null
}

/**
 * One premade product line of a sale, with how many pieces can be repaired.
 * Always refetched: a return or an edit of the sale changes the count.
 */
export function useSoldProduct(itemId: string | null) {
  return useQuery({
    queryKey: ['sold-product', itemId],
    queryFn: () => fetchSoldProduct(itemId as string),
    enabled: itemId !== null,
    staleTime: 0,
  })
}
