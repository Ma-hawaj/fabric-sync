import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { Order, PaymentType } from '../types/orders'

interface ReceiveRepairInput {
  orderId: string
  repairId: string
  amount: number
  paymentType: PaymentType | null
  /** Whose drawer it went into; null means the invoice's branch. */
  branchId: string | null
}

async function receiveRepair({
  orderId,
  repairId,
  amount,
  paymentType,
  branchId,
}: ReceiveRepairInput): Promise<Order> {
  const { data } = await apiClient.post<Order>(
    `/orders/${orderId}/repairs/${repairId}/receive`,
    { amount, paymentType, branchId },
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
