import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { StocktakeSheetRow } from '../types/stock'

/** Every countable item with its system quantity at one location. */
export function useStocktakeSheet(locationId: string) {
  return useQuery({
    queryKey: ['stocktake-sheet', locationId],
    queryFn: async () =>
      (
        await apiClient.get<StocktakeSheetRow[]>('/stocktakes/sheet', {
          params: { locationId },
        })
      ).data,
    enabled: locationId !== '',
    staleTime: 1000 * 60 * 5, // 5 minutes
  })
}
