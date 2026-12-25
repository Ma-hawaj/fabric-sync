import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { ItemKind } from '../types/stock'
import { invalidateStock } from './invalidate-stock'

export interface TransferStockInput {
  itemKind: ItemKind
  itemId: string
  fromLocationId: string
  toLocationId: string
  quantity: number
}

export function useTransferStock() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ itemKind, itemId, ...input }: TransferStockInput) =>
      (
        await apiClient.post<unknown>(
          `/${itemKind === 'material' ? 'materials' : 'products'}/${itemId}/stock/transfer`,
          input,
        )
      ).data,
    // Moving material also changes which production location can be inferred,
    // which is why orders are refreshed along with the stock lists.
    onSuccess: () => invalidateStock(queryClient),
  })
}
