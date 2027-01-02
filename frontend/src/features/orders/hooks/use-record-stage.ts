import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { confirmWithoutSheet } from '../lib/order-sheets'
import { useSetOrderStage } from './use-set-order-stage'
import type { Order, OrderStageEntry, OrderStageStatus } from '../types/orders'

/**
 * One-click stage progress from the orders table: the same request the
 * tracking panel's Done/Skip/Undo buttons send, with the toast. A delivery
 * goes to the invoice's receiving branch, so there is nothing to ask for.
 */
export function useRecordStage() {
  const mutation = useSetOrderStage()

  const record = async (
    order: Order,
    stage: OrderStageEntry,
    status: OrderStageStatus,
  ) => {
    if (status !== 'pending' && !(await confirmWithoutSheet(order))) return
    const pending = mutation.mutateAsync({
      orderId: order.id,
      stageId: stage.stageId,
      status,
      locationId:
        status === 'done' && stage.requiresDelivery
          ? (order.receivingLocationId ?? undefined)
          : undefined,
    })
    const label = `ORD-${order.orderNumber}`
    toast.promise(pending, {
      loading: 'Updating stage...',
      success:
        status === 'pending'
          ? `${label}: ${stage.name} was reopened.`
          : `${label}: ${stage.name} was marked ${status}.`,
      error: (error) =>
        error instanceof ApiError && error.status === 400
          ? error.message
          : 'Could not update this stage. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
  }

  return { record, isPending: mutation.isPending }
}
