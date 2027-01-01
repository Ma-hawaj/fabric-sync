import type { User } from '@/features/users/types/user'
import type {
  Order,
  OrderStageEntry,
  OrderStageStatus,
  RepairListItem,
  RepairStatus,
} from '../types/orders'

// The single place the tracking display rules live, mirroring the derivation in
// the Rust service. The Stage column, the Repairs column, and the tracking sheet
// all read from here rather than re-deriving labels inline.

export const NOT_STARTED = 'Not started'
export const COMPLETED = 'Completed'

/**
 * What the Stage column shows. `currentStage` is null once every applicable
 * stage is done or skipped; nothing recorded at all reads as not started, which
 * is a more useful distinction on the list than repeating the first stage name.
 */
export function currentStageLabel(order: Order): string {
  if (order.outcome === 'cancelled') return 'Cancelled'
  if (order.outcome === 'returned') return 'Returned'
  if (order.currentStage === null) return COMPLETED
  const untouched = order.stages.every((stage) => stage.status === 'pending')
  return untouched ? NOT_STARTED : order.currentStage
}

/** What the Collection column says: Pending, Ready for pickup, Collected. */
export function collectionStatusLabel(
  order: Pick<Order, 'status' | 'collectionMethod'>,
): string {
  if (order.status === 'collected') return 'Collected'
  if (order.status === 'pending') return 'Pending'
  return `Ready for ${order.collectionMethod === 'delivery' ? 'delivery' : 'pickup'}`
}

/** Every label the Stage filter can offer, in checklist order. */
export function stageFilterOptions(orders: Order[]): string[] {
  const names = new Map<string, number>()
  for (const order of orders) {
    for (const stage of order.stages) {
      names.set(stage.name, stage.sortOrder)
    }
  }
  const ordered = [...names.entries()]
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name)

  return [NOT_STARTED, ...ordered, COMPLETED, 'Cancelled', 'Returned']
}

/** The checklist in working order, the same order the backend's chain uses. */
function orderedStages(stages: OrderStageEntry[]): OrderStageEntry[] {
  return [...stages].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
  )
}

/**
 * The stage the orders table's "Next step" button acts on: the first
 * applicable pending stage. Null once the order is finished or closed, since a
 * cancelled or returned garment isn't being worked on any more.
 */
export function nextStage(order: Order): OrderStageEntry | null {
  if (order.outcome !== 'active') return null
  return (
    orderedStages(order.stages).find(
      (stage) => stage.applicable && stage.status === 'pending',
    ) ?? null
  )
}

/**
 * The most recently recorded applicable stage — the only one the backend lets
 * be reopened, since undo runs newest-first. Null when nothing is recorded.
 */
export function lastRecordedStage(order: Order): OrderStageEntry | null {
  if (order.outcome !== 'active') return null
  return (
    orderedStages(order.stages)
      .reverse()
      .find((stage) => stage.applicable && stage.status !== 'pending') ?? null
  )
}

/**
 * Why a stage can't be marked done straight from the table, or null when it
 * can: a delivery has to know where it's going, which is the invoice's
 * receiving branch.
 */
export function quickDoneBlockedReason(
  order: Order,
  stage: OrderStageEntry,
): string | null {
  if (stage.requiresDelivery && !order.receivingLocationId) {
    return 'Set a receiving branch on the invoice before completing this delivery.'
  }
  return null
}

export interface StageMovePlan {
  complete: OrderStageEntry[]
  reopen: OrderStageEntry[]
}

/**
 * What moving the order to a stage changes; null finishes every stage.
 * Mirrors `plan_stage_move` in the Rust service: earlier pending stages are
 * completed, the target and everything recorded after it is reopened, and
 * stages that don't apply are left alone.
 */
export function planStageMove(
  order: Order,
  stageId: string | null,
): StageMovePlan {
  const stages = orderedStages(order.stages)
  const target =
    stageId === null
      ? stages.length
      : stages.findIndex((stage) => stage.stageId === stageId)
  if (target === -1) return { complete: [], reopen: [] }
  return {
    complete: stages
      .slice(0, target)
      .filter((stage) => stage.applicable && stage.status === 'pending'),
    reopen: stages
      .slice(target)
      .filter((stage) => stage.applicable && stage.status !== 'pending'),
  }
}

/**
 * The stages an order can be moved to, in checklist order. A stage retired
 * from the catalog stays on orders that recorded it, but can't be moved to.
 */
export function moveTargets(
  order: Order,
  catalog: readonly { id: string; isActive: boolean }[],
): OrderStageEntry[] {
  if (order.outcome !== 'active') return []
  const retired = new Set(
    catalog.filter((stage) => !stage.isActive).map((stage) => stage.id),
  )
  return orderedStages(order.stages).filter(
    (stage) => stage.applicable && !retired.has(stage.stageId),
  )
}

const listFormatter = new Intl.ListFormat('en-US')

/** "Marks Cutting and Stitching done.", "Reopens Ironing and Checking." */
export function stageMoveSummary(plan: StageMovePlan, order: Order): string {
  const names = (stages: OrderStageEntry[]) =>
    listFormatter.format(stages.map((stage) => stage.name))
  const parts: string[] = []
  if (plan.complete.length > 0) {
    parts.push(`Marks ${names(plan.complete)} done.`)
  }
  if (plan.complete.some((stage) => stage.requiresDelivery)) {
    parts.push(`Delivered to ${order.receivingLocation}.`)
  }
  if (plan.reopen.length > 0) parts.push(`Reopens ${names(plan.reopen)}.`)
  return parts.join(' ')
}

export function stageBadgeVariant(
  status: OrderStageStatus,
): 'default' | 'secondary' | 'outline' {
  if (status === 'done') return 'default'
  if (status === 'skipped') return 'secondary'
  return 'outline'
}

/**
 * Why a stage can't be acted on right now, or null when it can. Mirrors the
 * backend's sequence rule: a pending stage waits on every earlier applicable
 * stage, and a recorded stage can only be reopened once every later
 * applicable stage is pending again. Stages that don't apply are transparent
 * to the chain in both directions.
 */
export function stageLockedReason(
  stages: OrderStageEntry[],
  stageId: string,
): string | null {
  const ordered = [...stages].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
  )
  const pos = ordered.findIndex((stage) => stage.stageId === stageId)
  if (pos === -1) return null
  const target = ordered[pos]
  if (!target.applicable) return null

  // A pending stage only waits on its predecessors — deliberately no
  // successor check, so a gap left by older data can still be filled in.
  if (target.status === 'pending') {
    const blocker = ordered
      .slice(0, pos)
      .find((stage) => stage.applicable && stage.status === 'pending')
    return blocker ? `Complete "${blocker.name}" first.` : null
  }

  // A recorded stage (reopen or re-record) waits on its successors.
  const later = ordered
    .slice(pos + 1)
    .find((stage) => stage.applicable && stage.status !== 'pending')
  return later ? `Undo "${later.name}" first.` : null
}

/** Whether a stage's Done/Skip/Undo actions are currently unavailable. */
export function isStageLocked(
  stages: OrderStageEntry[],
  stageId: string,
): boolean {
  return stageLockedReason(stages, stageId) !== null
}

export function stageStatusLabel(entry: OrderStageEntry): string {
  if (!entry.applicable) return 'Not needed'
  if (entry.status === 'done') return 'Done'
  if (entry.status === 'skipped') return 'Skipped'
  return 'Pending'
}

const stageDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/**
 * "Jul 20, 10:03 AM → Jul 20, 2:15 PM" once a stage is done or skipped;
 * "Waiting since Jul 22, 9:00 AM" for the stage currently outstanding; null
 * for anything not yet reached. Start times are derived, not stored — a stage
 * starts the moment the previous one finished.
 */
export function stageTimingLabel(entry: OrderStageEntry): string | null {
  if (!entry.startedAt) return null

  const started = stageDateTimeFormatter.format(new Date(entry.startedAt))
  if (entry.completedAt) {
    const finished = stageDateTimeFormatter.format(new Date(entry.completedAt))
    return `${started} → ${finished}`
  }
  return `Waiting since ${started}`
}

const REPAIR_STATUS_LABELS: Record<RepairStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  completed: 'Ready',
  cancelled: 'Cancelled',
  received: 'Collected',
}

export function repairStatusLabel(status: RepairStatus): string {
  return REPAIR_STATUS_LABELS[status]
}

/** Completed, cancelled and received repairs are finished; the rest need work. */
export function isRepairFinished(status: RepairStatus): boolean {
  return (
    status === 'completed' || status === 'cancelled' || status === 'received'
  )
}

/** `ORD-7` for a tailored garment; a premade item goes by its name. */
export function repairGarmentLabel(
  repair: Pick<RepairListItem, 'orderNumber' | 'garment'>,
): string {
  return repair.orderNumber === null
    ? repair.garment
    : `ORD-${repair.orderNumber}`
}

/**
 * Whether the garment is back for a repair that hasn't been handed over or
 * cancelled — the orders list's `hasActiveRepair` column, computed the same way
 * on the server.
 */
export function hasActiveRepair(order: Order): boolean {
  return order.repairs.some(
    (repair) =>
      repair.status === 'open' ||
      repair.status === 'in_progress' ||
      repair.status === 'completed',
  )
}

export function openRepairCount(order: Order): number {
  if (order.outcome === 'cancelled' || order.outcome === 'returned') return 0
  return order.repairs.filter(
    (repair) => repair.status === 'open' || repair.status === 'in_progress',
  ).length
}

/**
 * Who a stage's assignee picker offers: only the people on the stage's staff
 * list (set on the Order Stages page). An empty list offers nobody. The
 * current assignee stays in the list even if they've since been taken off the
 * stage, so the picker can still show their name.
 */
export function assignableUsers(
  users: User[],
  workerIds: readonly string[],
  currentAssigneeId: string | null | undefined,
): User[] {
  const allowed = new Set(workerIds)
  return users.filter(
    (user) => allowed.has(user.id) || user.id === currentAssigneeId,
  )
}
