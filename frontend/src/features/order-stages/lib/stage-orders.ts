import { multiSelectParam } from '@/lib/list-params'
import { NOT_STARTED } from '@/features/orders/lib/order-tracking'
import { checklistOrder } from '@/features/orders/lib/stage-colors'
import type { OrderStage } from '../types/order-stage'

/**
 * The Orders page narrowed to the orders waiting at a stage. An order nobody
 * has worked on yet reads "Not started" there instead of its first stage, so
 * the stage every order starts at brings those in too.
 */
export function stageOrdersSearch(stage: OrderStage, stages: OrderStage[]) {
  const first = checklistOrder(stages).find((entry) => !entry.requiresDelivery)
  return {
    stage:
      stage.id === first?.id
        ? multiSelectParam(NOT_STARTED, stage.name)
        : multiSelectParam(stage.name),
  }
}
