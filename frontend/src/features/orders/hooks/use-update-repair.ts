import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { RepairListItem, RepairStatus } from '../types/orders'
import { invalidateRepairs } from './invalidate-repairs'

// PATCH accepts any subset, so this serves both the Complete/Cancel actions
// (which send only `status`) and any later edit of the reason or charge.
interface UpdateRepairInput {
  repairId: string
  reason?: string
  charge?: number
  status?: RepairStatus
  notes?: string
}

async function updateRepair({
  repairId,
  ...changes
}: UpdateRepairInput): Promise<RepairListItem> {
  const { data } = await apiClient.patch<RepairListItem>(
    `/repairs/${repairId}`,
    changes,
  )
  return data
}

export function useUpdateRepair() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: updateRepair,
    onSuccess: () => {
      invalidateRepairs(queryClient)
      void queryClient.invalidateQueries({
        queryKey: ['notification-attention'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['notification-attention-summary'],
      })
    },
  })
}
