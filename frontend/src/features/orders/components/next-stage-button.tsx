import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { useRecordStage } from '../hooks/use-record-stage'
import { nextStage, quickDoneBlockedReason } from '../lib/order-tracking'
import type { Order } from '../types/orders'

/**
 * The orders table's "Next step" cell: marks the order's current stage done in
 * one click, the way the Repairs page moves a repair along. Nothing renders
 * once every stage is done or the order is closed.
 */
export function NextStageButton({ order }: { order: Order }) {
  const { record, isPending } = useRecordStage()
  const stage = nextStage(order)
  if (!stage) return null
  const blocked = quickDoneBlockedReason(order, stage)

  return (
    <PermissionGuard method="POST" path="/orders/:id/stages/:stageId">
      <Button
        size="sm"
        variant="outline"
        className="max-w-full"
        title={blocked ?? `Mark ${stage.name} done`}
        disabled={blocked !== null || isPending}
        onClick={() => void record(order, stage, 'done')}
      >
        <span className="truncate">Finish {stage.name}</span>
      </Button>
    </PermissionGuard>
  )
}
