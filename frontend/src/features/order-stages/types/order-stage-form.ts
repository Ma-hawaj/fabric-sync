import type { OrderStage } from './order-stage'

export interface OrderStageFormValues {
  name: string
  sortOrder: number | ''
  requiresDelivery: boolean
  isActive: boolean
  workerIds: string[]
}

export function createEmptyOrderStageForm(): OrderStageFormValues {
  return {
    name: '',
    sortOrder: '',
    requiresDelivery: false,
    isActive: true,
    workerIds: [],
  }
}

export function orderStageToFormValues(
  stage: OrderStage,
): OrderStageFormValues {
  return {
    name: stage.name,
    sortOrder: stage.sortOrder,
    requiresDelivery: stage.requiresDelivery,
    isActive: stage.isActive,
    workerIds: [...stage.workerIds],
  }
}
