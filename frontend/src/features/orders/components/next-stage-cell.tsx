import { ChevronDownIcon } from 'lucide-react'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { useRecordStage } from '../hooks/use-record-stage'
import { MoveStageMenu, useStageMove } from './move-stage'
import { StageAssigneePicker } from './stage-assignee-picker'
import { nextStage, quickDoneBlockedReason } from '../lib/order-tracking'
import type { Order } from '../types/orders'

/**
 * The orders table's "Next step" cell: who's on the order's current stage, and
 * a button that marks it done in one click, the way the Repairs page moves a
 * repair along. The arrow beside it moves the order several stages at once.
 * Nothing renders once every stage is done or the order is
 * closed.
 */
export function NextStageCell({ order }: { order: Order }) {
  const { record, isPending } = useRecordStage()
  const move = useStageMove(order)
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
        <div className="flex shrink-0">
          <Button
            size="sm"
            variant="outline"
            className="w-40 rounded-e-none"
            title={blocked ?? `Mark ${stage.name} done`}
            disabled={blocked !== null || isPending || move.isPending}
            onClick={() => void record(order, stage, 'done')}
          >
            <span className="truncate">Finish {stage.name}</span>
          </Button>
          <MoveStageMenu
            order={order}
            move={move}
            trigger={
              <Button
                size="icon-sm"
                variant="outline"
                className="-ms-px rounded-s-none"
                aria-label={`Move ORD-${order.orderNumber} to another stage`}
                title="Move to another stage"
              />
            }
          >
            <ChevronDownIcon />
          </MoveStageMenu>
        </div>
        {move.confirmDialog}
      </PermissionGuard>
    </div>
  )
}
