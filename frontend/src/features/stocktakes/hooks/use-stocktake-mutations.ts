import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { invalidateStock } from '@/features/stock/hooks/invalidate-stock'
import type { ItemKind } from '@/features/stock/types/stock'
import type { SaveCountInput, SheetRow, Stocktake } from '../types/stocktake'

/** Everything a change to one stocktake shows up in. */
function invalidateStocktake(queryClient: QueryClient, id: string) {
  void queryClient.invalidateQueries({ queryKey: ['stocktakes'] })
  void queryClient.invalidateQueries({ queryKey: ['stocktake', id] })
  void queryClient.invalidateQueries({ queryKey: ['stocktake-sheet', id] })
}

export interface StartStocktakeInput {
  locationId: string
  note?: string
}

export function useStartStocktake() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: StartStocktakeInput) =>
      (await apiClient.post<Stocktake>('/stocktakes', input)).data,
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ['stocktakes'] }),
  })
}

/** Saves (or replaces) one item's count. Each count is its own request. */
export function useSaveCount(stocktakeId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: SaveCountInput) =>
      (await apiClient.put<SheetRow>(`/stocktakes/${stocktakeId}/lines`, input))
        .data,
    onSuccess: () => invalidateStocktake(queryClient, stocktakeId),
  })
}

export function useClearCount(stocktakeId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      itemKind,
      itemId,
    }: {
      itemKind: ItemKind
      itemId: string
    }) =>
      (
        await apiClient.delete<SheetRow>(
          `/stocktakes/${stocktakeId}/lines/${itemKind}/${itemId}`,
        )
      ).data,
    onSuccess: () => invalidateStocktake(queryClient, stocktakeId),
  })
}

export type CloseAction = 'confirm' | 'abandon'

/** Confirms (applies the counts) or abandons (writes nothing) a draft. */
export function useCloseStocktake(stocktakeId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      action,
      note,
    }: {
      action: CloseAction
      note?: string
    }) =>
      (
        await apiClient.post<Stocktake>(
          `/stocktakes/${stocktakeId}/${action}`,
          { note },
        )
      ).data,
    onSuccess: (_, { action }) => {
      invalidateStocktake(queryClient, stocktakeId)
      if (action === 'confirm') invalidateStock(queryClient)
    },
  })
}
