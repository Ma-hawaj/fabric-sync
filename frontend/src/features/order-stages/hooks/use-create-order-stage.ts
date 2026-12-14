import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { OrderStage } from '../types/order-stage'
import type { OrderStageFormValues } from '../types/order-stage-form'

async function createOrderStage(
  values: OrderStageFormValues,
): Promise<OrderStage> {
  const { data } = await apiClient.post<OrderStage>('/order-stages', {
    name: values.name,
    sortOrder: Number(values.sortOrder),
    requiresDelivery: values.requiresDelivery,
    customerMilestone: values.customerMilestone,
  })
  return data
}

export function useCreateOrderStage() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: createOrderStage,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['order-stages'] })
      // An order's checklist is derived from this list, so every order's
      // stages and current stage change the moment the catalog does.
      void queryClient.invalidateQueries({ queryKey: ['orders'] })
    },
  })
}
