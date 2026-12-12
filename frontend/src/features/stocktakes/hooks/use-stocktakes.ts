import { useQuery } from '@tanstack/react-query'
import { useListQuery } from '@/hooks/use-list-query'
import { apiClient } from '@/lib/api'
import type { SheetRow, Stocktake, StocktakePreview } from '../types/stocktake'

/** The stocktakes page, paged, filtered and sorted on the server. */
export function useStocktakes(searchParams: URLSearchParams) {
  return useListQuery<Stocktake>({
    endpoint: '/stocktakes',
    queryKey: 'stocktakes',
    searchParams,
  })
}

/** One stocktake with its progress. */
export function useStocktake(id: string) {
  return useQuery({
    queryKey: ['stocktake', id],
    queryFn: async () =>
      (await apiClient.get<Stocktake>(`/stocktakes/${id}`)).data,
    staleTime: 1000 * 60 * 5,
  })
}

/**
 * One page of a stocktake's sheet. Cached under `['stocktake-sheet', id,
 * request]`, so a count invalidates just this stocktake's pages.
 */
export function useStocktakeSheet(id: string, searchParams: URLSearchParams) {
  return useListQuery<SheetRow>({
    endpoint: `/stocktakes/${id}/items`,
    queryKey: 'stocktake-sheet',
    scope: id,
    searchParams,
  })
}

/**
 * What confirming would do right now. Always refetched when asked for (no
 * stale time): it changes with every sale, so the confirm dialog must show
 * the current answer.
 */
export function useStocktakePreview(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['stocktake', id, 'preview'],
    queryFn: async () =>
      (await apiClient.get<StocktakePreview>(`/stocktakes/${id}/preview`)).data,
    staleTime: 0,
    enabled,
  })
}
