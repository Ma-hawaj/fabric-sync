import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { SheetOrder } from '../lib/order-sheets'

/** Records that staff have these sheets on paper. */
export function useRecordSheetPrints() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (orders: SheetOrder[]) => {
      await apiClient.post('/orders/sheet-prints', { orders })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['orders'] }),
  })
}
