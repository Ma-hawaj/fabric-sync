import { useListQuery } from '@/hooks/use-list-query'
import type { StockMovement } from '../types/stock'

/** The stock ledger, paged, filtered and sorted on the server. */
export function useStockMovements(searchParams: URLSearchParams) {
  return useListQuery<StockMovement>({
    endpoint: '/stock-movements',
    queryKey: 'stock-movements',
    searchParams,
  })
}
