import { useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { CheckCheckIcon, CheckIcon, CircleIcon, MapPinIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useOrderStages } from '@/features/order-stages/hooks/use-order-stages'
import { ApiError } from '@/lib/api'
import { confirmWithoutSheet } from '../lib/order-sheets'
import { useMoveOrder } from '../hooks/use-move-order'
import {
  moveTargets,
  nextStage,
  planStageMove,
  stageMoveSummary,
} from '../lib/order-tracking'
import type { Order, OrderStageEntry } from '../types/orders'

/** Where a move goes; null finishes every stage. */
type Target = OrderStageEntry | null

/**
 * Moves an order straight to a stage. Going forward saves at once; going back
 * reopens recorded stages, so it asks first through `confirmDialog`, which the
 * caller has to render.
 */
export function useStageMove(order: Order) {
  const mutation = useMoveOrder()
  const [confirming, setConfirming] = useState<OrderStageEntry | null>(null)
  const label = `ORD-${order.orderNumber}`

  const save = async (target: Target, reopen: boolean) => {
    // A move back can still complete an earlier pending stage on the way.
    const advances =
      planStageMove(order, target?.stageId ?? null).complete.length > 0
    if (advances && !(await confirmWithoutSheet(order))) return
    const pending = mutation.mutateAsync({
      orderId: order.id,
      stageId: target?.stageId ?? null,
      reopen,
    })
    toast.promise(pending, {
      loading: 'Moving order...',
      success: target
        ? `${label} moved to ${target.name}.`
        : `${label}: all stages are done.`,
      error: (error) =>
        error instanceof ApiError && error.status === 409
          ? 'This order has changed since the page loaded. Check it and try again.'
          : error instanceof ApiError && error.status === 400
            ? error.message
            : 'Could not move this order. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
  }

  const requestMove = (target: Target) => {
    if (target && planStageMove(order, target.stageId).reopen.length > 0) {
      setConfirming(target)
      return
    }
    void save(target, false)
  }

  const confirmDialog: ReactNode = (
    <Dialog
      open={confirming !== null}
      onOpenChange={(open) => !open && setConfirming(null)}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Move {label} back to {confirming?.name}?
          </DialogTitle>
          <DialogDescription>
            {confirming &&
              `${stageMoveSummary(planStageMove(order, confirming.stageId), order)} Their completion times and notes will be lost.`}
            {order.status === 'ready' &&
              ' The order will no longer be marked ready.'}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirming(null)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              setConfirming(null)
              void save(confirming, true)
            }}
          >
            Move Back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )

  return {
    requestMove,
    confirmDialog,
    isPending: mutation.isPending,
  }
}

export type StageMove = ReturnType<typeof useStageMove>

/** The stages an order can be moved to, given the live catalog. */
export function useMoveTargets(order: Order) {
  const { data: catalog } = useOrderStages()
  return moveTargets(order, catalog)
}

/** A button opening the list of stages an order can be moved to. */
export function MoveStageMenu({
  order,
  move,
  trigger,
  children,
}: {
  order: Order
  move: StageMove
  trigger: ReactElement
  children: ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={move.isPending} render={trigger}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <MoveStageItems order={order} move={move} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The stages themselves, with what each move does. Also the row menu's "Move
 * to Stage" submenu, which mounts it (and so asks for the catalog) only when
 * opened.
 */
export function MoveStageItems({
  order,
  move,
}: {
  order: Order
  move: StageMove
}) {
  const current = nextStage(order)
  const targets = useMoveTargets(order)

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Move ORD-{order.orderNumber} to</DropdownMenuLabel>
        {targets.map((stage) => {
          const isCurrent = stage.stageId === current?.stageId
          const Icon = isCurrent
            ? MapPinIcon
            : stage.status === 'pending'
              ? CircleIcon
              : CheckIcon
          return (
            <MoveItem
              key={stage.stageId}
              icon={<Icon />}
              name={stage.name}
              detail={
                isCurrent
                  ? 'The order is here now.'
                  : stageMoveSummary(planStageMove(order, stage.stageId), order)
              }
              disabled={isCurrent}
              onClick={() => move.requestMove(stage)}
            />
          )
        })}
      </DropdownMenuGroup>
      {current && (
        <>
          <DropdownMenuSeparator />
          <MoveItem
            icon={<CheckCheckIcon />}
            name="All stages done"
            detail={stageMoveSummary(planStageMove(order, null), order)}
            onClick={() => move.requestMove(null)}
          />
        </>
      )}
    </>
  )
}

function MoveItem({
  icon,
  name,
  detail,
  disabled,
  onClick,
}: {
  icon: ReactNode
  name: string
  detail: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      onClick={onClick}
      className="items-start py-1.5 [&>svg]:mt-0.5"
    >
      {icon}
      <span className="min-w-0">
        <span className="block font-medium">{name}</span>
        <span className="block text-muted-foreground">{detail}</span>
      </span>
    </DropdownMenuItem>
  )
}
