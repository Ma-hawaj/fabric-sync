import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { ConfirmStocktakeInput, ConfirmedStocktake } from '../types/stock'
import { invalidateStock } from './invalidate-stock'

export function useConfirmStocktake() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: ConfirmStocktakeInput) =>
      (await apiClient.post<ConfirmedStocktake>('/stocktakes', input)).data,
    // A 409 means stock moved during the count: the sheet is refetched either
    // way, so the next attempt compares against live quantities.
    onSettled: () => invalidateStock(queryClient),
  })
}
