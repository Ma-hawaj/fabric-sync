import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { ItemKind, ReorderLevelInput } from '../types/stock'
import { invalidateStock } from './invalidate-stock'

export interface SetReorderLevelsInput {
  itemKind: ItemKind
  itemId: string
  levels: ReorderLevelInput[]
}

export function useSetReorderLevels() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ itemKind, itemId, levels }: SetReorderLevelsInput) =>
      (
        await apiClient.put<unknown>(
          `/${itemKind === 'material' ? 'materials' : 'products'}/${itemId}/reorder-levels`,
          { levels },
        )
      ).data,
    onSuccess: () => invalidateStock(queryClient),
  })
}
