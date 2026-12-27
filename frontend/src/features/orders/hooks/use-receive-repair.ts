import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { CollectionPayment } from '@/features/invoices/lib/split-payments'
import type { Order } from '../types/orders'

interface ReceiveRepairInput {
  orderId: string
  repairId: string
  /** Taken at handover, one per method used; empty takes no money. */
  payments: CollectionPayment[]
}

async function receiveRepair({
  orderId,
  repairId,
  payments,
}: ReceiveRepairInput): Promise<Order> {
  const { data } = await apiClient.post<Order>(
    `/orders/${orderId}/repairs/${repairId}/receive`,
    { payments },
  )
  return data
}

export function useReceiveRepair() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: receiveRepair,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['orders'] })
      void queryClient.invalidateQueries({ queryKey: ['repairs'] })
    },
  })
}
