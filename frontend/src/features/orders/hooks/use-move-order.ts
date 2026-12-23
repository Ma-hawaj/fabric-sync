import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { Order } from '../types/orders'

interface MoveOrderInput {
  orderId: string
  /** The stage the garment is at now; null once every stage is done. */
  stageId: string | null
  /** Must be true for a move back, which reopens recorded stages. */
  reopen: boolean
}

async function moveOrder({ orderId, ...body }: MoveOrderInput): Promise<Order> {
  const { data } = await apiClient.put<Order>(
    `/orders/${orderId}/current-stage`,
    body,
  )
  return data
}

export function useMoveOrder() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: moveOrder,
    // Settled, not success: a refused move means this page's progress is out
    // of date, so it needs the refresh just as much.
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['orders'] }),
        queryClient.invalidateQueries({ queryKey: ['invoices'] }),
      ])
    },
  })
}
