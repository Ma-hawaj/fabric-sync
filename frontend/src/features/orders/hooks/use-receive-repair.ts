import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { PaymentType, RepairListItem } from '../types/orders'
import { invalidateRepairs } from './invalidate-repairs'

interface ReceiveRepairInput {
  repairId: string
  amount: number
  paymentType: PaymentType | null
}

async function receiveRepair({
  repairId,
  amount,
  paymentType,
}: ReceiveRepairInput): Promise<RepairListItem> {
  const { data } = await apiClient.post<RepairListItem>(
    `/repairs/${repairId}/receive`,
    { amount, paymentType },
  )
  return data
}

export function useReceiveRepair() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: receiveRepair,
    onSuccess: () => invalidateRepairs(queryClient),
  })
}
