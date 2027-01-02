import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { CollectionPayment } from '@/features/invoices/lib/split-payments'
import type { RepairListItem } from '../types/orders'
import { invalidateRepairs } from './invalidate-repairs'

interface ReceiveRepairInput {
  repairId: string
  /** Taken at handover, one per method used; empty takes no money. */
  payments: CollectionPayment[]
  /** Whose drawer it all went into; null means the invoice's branch. */
  branchId: string | null
}

async function receiveRepair({
  repairId,
  payments,
  branchId,
}: ReceiveRepairInput): Promise<RepairListItem> {
  const { data } = await apiClient.post<RepairListItem>(
    `/repairs/${repairId}/receive`,
    { payments, branchId },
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
