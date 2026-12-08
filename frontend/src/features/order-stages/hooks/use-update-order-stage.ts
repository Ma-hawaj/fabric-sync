import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { OrderStage } from '../types/order-stage'

// PATCH accepts any subset of the fields, so this serves both the edit form
// (which sends all of them) and the list page's activate/deactivate action
// (which sends only `isActive`).
export interface UpdateOrderStageInput {
  id: string
  name?: string
  sortOrder?: number
  requiresDelivery?: boolean
  isActive?: boolean
  /** Replaces the stage's staff list; omit to leave it unchanged. */
  workerIds?: string[]
}

async function updateOrderStage({
  id,
  ...changes
}: UpdateOrderStageInput): Promise<OrderStage> {
  const { data } = await apiClient.patch<OrderStage>(
    `/order-stages/${id}`,
    changes,
  )
  return data
}

export function useUpdateOrderStage() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: updateOrderStage,
    onSuccess: () => {
      // The list cache holds one envelope per request, so invalidate rather
      // than patch — this also refreshes the assignee pickers' staff lists.
      void queryClient.invalidateQueries({ queryKey: ['order-stages'] })
      // Retiring or reordering a stage rewrites every order's checklist, since
      // the checklist is derived from this list rather than stored per order.
      void queryClient.invalidateQueries({ queryKey: ['orders'] })
    },
  })
}
