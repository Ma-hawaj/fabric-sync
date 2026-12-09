import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { useRecordStage } from '../hooks/use-record-stage'
import { StageAssigneePicker } from './stage-assignee-picker'
import { nextStage, quickDoneBlockedReason } from '../lib/order-tracking'
import type { Order } from '../types/orders'

/**
 * The orders table's "Next step" cell: who's on the order's current stage, and
 * a button that marks it done in one click, the way the Repairs page moves a
 * repair along. Nothing renders once every stage is done or the order is
 * closed.
 */
export function NextStageCell({ order }: { order: Order }) {
  const { record, isPending } = useRecordStage()
  const stage = nextStage(order)
  if (!stage) return null
  const blocked = quickDoneBlockedReason(order, stage)

  return (
    <div className="flex items-center gap-1.5">
      <PermissionGuard
        method="PUT"
        path="/orders/:id/stages/:stageId/assignee"
        fallback={
          <span className="w-36 truncate text-xs text-muted-foreground">
            {stage.assigneeName ?? 'Unassigned'}
          </span>
        }
      >
        <StageAssigneePicker
          order={order}
          stage={stage}
          className="w-36 max-w-36"
        />
      </PermissionGuard>
      <PermissionGuard method="POST" path="/orders/:id/stages/:stageId">
        <Button
          size="sm"
          variant="outline"
          className="w-44 shrink-0 justify-start"
          title={blocked ?? `Mark ${stage.name} done`}
          disabled={blocked !== null || isPending}
          onClick={() => void record(order, stage, 'done')}
        >
          <span className="truncate">Finish {stage.name}</span>
        </Button>
      </PermissionGuard>
    </div>
  )
}
