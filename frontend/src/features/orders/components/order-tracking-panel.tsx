import { RoleGuard } from '@/components/role-guard'
import { PermissionGuard } from '@/components/permission-guard'
import { useState } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { CURRENCY } from '@/lib/currency'
import { ApiError } from '@/lib/api'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { PRODUCTION_FILTERS } from '@/features/locations/lib/location-filters'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import type { Location } from '@/features/locations/types/location'
import {
  isRepairFinished,
  repairStatusLabel,
  stageBadgeVariant,
  stageLockedReason,
  stageStatusLabel,
  stageTimingLabel,
} from '../lib/order-tracking'
import { useSetOrderStage } from '../hooks/use-set-order-stage'
import { useUpdateOrder } from '../hooks/use-update-order'
import { useUpdateRepair } from '../hooks/use-update-repair'
import { printInvoiceDocument } from '@/features/invoices/lib/print-invoice'
import { confirmWithoutSheet } from '../lib/order-sheets'
import { printRepairDocument } from '../lib/print-repair'
import { ReceiveRepairDialog } from './receive-repair-dialog'
import { MoveStageMenu, useMoveTargets, useStageMove } from './move-stage'
import type { StageMove } from './move-stage'
import { OrderSheetRow } from './sheet-status'
import { StageAssigneePicker } from './stage-assignee-picker'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import type {
  Order,
  OrderDetail,
  OrderRepair,
  OrderStageEntry,
  RepairListItem,
} from '../types/orders'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

interface OrderTrackingPanelProps {
  order: OrderDetail
  onLogRepair: (order: Order) => void
}

/**
 * The working end of the order page — where the production people act on the
 * order. Was once a drawer off the Orders list; on its own page it is plain
 * sections, so the checklist, the assignees, the destination pickers and the
 * repairs live (and refetch) right where the order is being managed.
 */
export function OrderTrackingPanel({
  order,
  onLogRepair,
}: OrderTrackingPanelProps) {
  if (order.outcome === 'cancelled' || order.outcome === 'returned') {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          This order is closed. Its production and repair history is preserved.
        </p>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Production history</h3>
          <ul className="space-y-2">
            {order.stages.map((stage) => (
              <li key={stage.stageId} className="rounded-lg border p-3 text-sm">
                <div className="flex justify-between gap-3">
                  <strong>{stage.name}</strong>
                  <Badge variant={stageBadgeVariant(stage.status)}>
                    {stageStatusLabel(stage)}
                  </Badge>
                </div>
                {stage.assigneeName && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {stage.assigneeName}
                  </p>
                )}
                {stageTimingLabel(stage) && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {stageTimingLabel(stage)}
                  </p>
                )}
                {stage.notes && <p className="mt-1">{stage.notes}</p>}
              </li>
            ))}
          </ul>
        </section>
        {order.repairs.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Repair history</h3>
            {order.repairs.map((repair) => (
              <div key={repair.id} className="rounded-lg border p-3 text-sm">
                <p>
                  {repair.reason} · {repairStatusLabel(repair.status)}
                </p>
                {repair.notes && (
                  <p className="text-muted-foreground">{repair.notes}</p>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
    )
  }
  return (
    <div className="space-y-6">
      <ProductionLocationPicker order={order} />
      <Separator />
      <section className="space-y-3">
        <OrderSheetRow order={order} />
        <StageChecklist order={order} stages={order.stages} />
      </section>
      <Separator />
      <RepairsSection order={order} onLogRepair={onLogRepair} />
    </div>
  )
}

function ProductionLocationPicker({ order }: { order: Order }) {
  const updateOrder = useUpdateOrder()
  // An existing order is never silently rewritten: the default is offered as
  // a one-tap action while production is still unassigned and uninferred.
  const stockDefault = useApplicableDefaultLocation('production')
  const showDefaultOffer =
    !order.productionLocationId && !order.productionLocationInferred

  const handleChange = async (productionLocationId: string) => {
    const pending = updateOrder.mutateAsync({
      orderId: order.id,
      productionLocationId,
    })
    toast.promise(pending, {
      loading: 'Assigning production location...',
      success: (updated) =>
        `Production moved to ${updated.productionLocation}.`,
      error: 'Could not assign this location. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
  }

  return (
    <section className="space-y-2">
      <Label htmlFor="production-location">Production branch</Label>
      <AsyncCombobox<Location>
        id="production-location"
        endpoint="/locations"
        queryKey="production-location-picker"
        searchField="name"
        filters={PRODUCTION_FILTERS}
        placeholder="Not assigned yet..."
        emptyMessage="No locations found."
        toOption={(location) => ({
          value: location.id,
          label: location.name,
        })}
        getValueLabel={(id) =>
          id === order.productionLocationId ? order.productionLocation : null
        }
        value={order.productionLocationId}
        onValueChange={(locationId) => {
          if (locationId !== null) void handleChange(locationId)
        }}
      />
      <p className="text-xs text-muted-foreground">
        {order.collectionMethod === 'delivery' ? (
          'Delivered to the customer after production.'
        ) : (
          <>
            Collected from {order.receivingLocation ?? 'an unassigned branch'}.
            A delivery stage only applies while these two differ.
          </>
        )}
      </p>
      {showDefaultOffer && stockDefault && (
        <Button
          size="sm"
          variant="outline"
          disabled={updateOrder.isPending}
          onClick={() => void handleChange(stockDefault.id)}
        >
          Use {stockDefault.name} (your default)
        </Button>
      )}
      {order.productionLocationInferred && (
        <p className="text-xs text-muted-foreground">
          Inferred from where {order.material} is stocked — pick a location to
          confirm it explicitly.
        </p>
      )}
    </section>
  )
}

function StageChecklist({
  order,
  stages,
}: {
  order: Order
  stages: OrderStageEntry[]
}) {
  const move = useStageMove(order)
  const heading = <h3 className="text-sm font-semibold">Production</h3>

  if (stages.length === 0) {
    return (
      <>
        {heading}
        <p className="text-sm text-muted-foreground">
          No stages are configured. Add one on the Order Stages page.
        </p>
      </>
    )
  }

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        {heading}
        <PermissionGuard method="PUT" path="/orders/:id/current-stage">
          <MoveStageMenu
            order={order}
            move={move}
            trigger={<Button size="sm" variant="outline" />}
          >
            Move to stage
            <ChevronDownIcon data-icon="inline-end" />
          </MoveStageMenu>
        </PermissionGuard>
      </div>
      <ul className="space-y-2">
        {stages.map((stage) => (
          <StageRow
            key={stage.stageId}
            order={order}
            stage={stage}
            move={move}
          />
        ))}
      </ul>
      {move.confirmDialog}
    </>
  )
}

function StageRow({
  order,
  stage,
  move,
}: {
  order: Order
  stage: OrderStageEntry
  move: StageMove
}) {
  const setStage = useSetOrderStage()
  const targets = useMoveTargets(order)

  // A delivery goes where the customer collects — the invoice's receiving
  // branch, riding along on the order — so there is no destination picker.
  // The backend still requires a location id, hence the guard on Done below.
  const needsDestination =
    stage.requiresDelivery && stage.applicable && stage.status !== 'done'
  const destinationId = order.receivingLocationId

  // Done, Skip and Undo are worked strictly in order: a stage waits on every earlier
  // applicable stage, and a recorded one can only be reopened newest-first.
  // The backend enforces the same rule, so this is display gating — the 400
  // branch below covers races (e.g. two tabs) that slip past it.
  const lockReason = stageLockedReason(order.stages, stage.stageId)
  const locked = lockReason !== null
  const { user } = useAuth()
  // A locked stage can still be jumped to, unless it has been retired.
  const canMoveHere =
    locked &&
    canAccess(user, 'PUT', '/orders/:id/current-stage') &&
    targets.some((target) => target.stageId === stage.stageId)

  const record = async (
    status: OrderStageEntry['status'],
    locationId?: string,
  ) => {
    if (status !== 'pending' && !(await confirmWithoutSheet(order))) return
    const pending = setStage.mutateAsync({
      orderId: order.id,
      stageId: stage.stageId,
      status,
      locationId,
    })
    toast.promise(pending, {
      loading: 'Updating stage...',
      success:
        status === 'pending'
          ? `${stage.name} was reopened.`
          : `${stage.name} was marked ${status}.`,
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

  return (
    <li className="rounded-lg border border-border/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={
                stage.applicable ? 'font-medium' : 'text-muted-foreground'
              }
            >
              {stage.name}
            </span>
            <Badge variant={stageBadgeVariant(stage.status)}>
              {stageStatusLabel(stage)}
            </Badge>
          </div>
          {!stage.applicable && (
            <p className="mt-1 text-xs text-muted-foreground">
              Not needed — produced at the collection branch.
            </p>
          )}
          {stageTimingLabel(stage) && (
            <p className="mt-1 text-xs text-muted-foreground">
              {stageTimingLabel(stage)}
            </p>
          )}
          {stage.location && (
            <p className="mt-1 text-xs text-muted-foreground">
              Delivered to {stage.location}.
            </p>
          )}
          {stage.notes && (
            <p className="mt-1 text-xs text-muted-foreground">{stage.notes}</p>
          )}
          {locked && !canMoveHere && (
            <p className="mt-1 text-xs text-muted-foreground">{lockReason}</p>
          )}
        </div>

        {stage.applicable && (
          <div className="flex shrink-0 items-center gap-1">
            <PermissionGuard
              method="PUT"
              path="/orders/:id/stages/:stageId/assignee"
              fallback={
                <span className="text-xs text-muted-foreground">
                  {stage.assigneeName ?? 'Unassigned'}
                </span>
              }
            >
              <StageAssigneePicker order={order} stage={stage} />
            </PermissionGuard>
            {canMoveHere ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-auto px-2"
                disabled={move.isPending || setStage.isPending}
                onClick={() => move.requestMove(stage)}
              >
                {stage.status === 'pending' ? 'Move here' : 'Back to here'}
              </Button>
            ) : stage.status === 'pending' ? (
              <>
                <PermissionGuard
                  method="POST"
                  path="/orders/:id/stages/:stageId"
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-auto px-2"
                    disabled={
                      setStage.isPending ||
                      move.isPending ||
                      locked ||
                      (needsDestination && !destinationId)
                    }
                    onClick={() =>
                      void record(
                        'done',
                        needsDestination
                          ? (destinationId ?? undefined)
                          : undefined,
                      )
                    }
                  >
                    Done
                  </Button>
                </PermissionGuard>
                <PermissionGuard
                  method="POST"
                  path="/orders/:id/stages/:stageId"
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-auto px-2"
                    disabled={setStage.isPending || move.isPending || locked}
                    onClick={() => void record('skipped')}
                  >
                    Skip
                  </Button>
                </PermissionGuard>
              </>
            ) : (
              <PermissionGuard method="POST" path="/orders/:id/stages/:stageId">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 w-auto px-2"
                  disabled={setStage.isPending || move.isPending || locked}
                  onClick={() => void record('pending')}
                >
                  Undo
                </Button>
              </PermissionGuard>
            )}
          </div>
        )}
      </div>

      {needsDestination && stage.status === 'pending' && (
        <p className="mt-1 text-xs text-muted-foreground">
          {destinationId
            ? `Delivers to ${order.receivingLocation}.`
            : 'Set a receiving branch on the invoice before completing this delivery.'}
        </p>
      )}
    </li>
  )
}

function RepairsSection({
  order,
  onLogRepair,
}: {
  order: Order
  onLogRepair: (order: Order) => void
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Repairs</h3>
        <PermissionGuard method="POST" path="/repairs">
          <Button
            size="sm"
            variant="outline"
            disabled={order.status !== 'collected'}
            title={
              order.status === 'collected'
                ? undefined
                : 'A repair can be opened once the customer has collected the order.'
            }
            onClick={() => onLogRepair(order)}
          >
            Log Repair
          </Button>
        </PermissionGuard>
      </div>

      {order.repairs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          This order has not come back for rework.
        </p>
      ) : (
        <div className="space-y-4">
          {order.repairs.map((repair) => (
            <RepairCard key={repair.id} order={order} repair={repair} />
          ))}
        </div>
      )}
    </section>
  )
}

function RepairCard({ order, repair }: { order: Order; repair: OrderRepair }) {
  const { user } = useAuth()
  const canNotify = canAccess(user, 'POST', '/invoices/:id/notifications')
  const [notify, setNotify] = useState(false)
  const updateRepair = useUpdateRepair()
  const [receiveOpen, setReceiveOpen] = useState(false)
  const [isPrinting, setIsPrinting] = useState(false)
  const finished = isRepairFinished(repair.status)

  // The global dialogs work on the flat RepairListItem shape — build one from
  // the order + repair riding along here.
  const asListItem = (item: OrderRepair): RepairListItem => ({
    id: item.id,
    orderId: order.id,
    orderNumber: order.orderNumber,
    productItemId: null,
    invoiceId: order.invoiceId,
    invoiceNumber: order.invoiceNumber,
    pickupInvoiceId: order.invoiceId,
    repairInvoiceId: item.invoiceId,
    repairInvoiceNumber: item.invoiceNumber,
    customerId: order.customerId,
    customerName: order.customerName,
    customerMobile: order.customerMobile,
    garment: order.material,
    reason: item.reason,
    reportedOn: item.reportedOn,
    charge: item.charge,
    invoiceTotal: item.invoiceTotal,
    balanceDue: item.balanceDue,
    paymentStatus: item.paymentStatus,
    status: item.status,
    completedAt: item.completedAt,
    receivedAt: item.receivedAt,
    fixedMeasurementId: item.fixedMeasurementId,
    notes: item.notes,
  })

  const setStatus = async (status: OrderRepair['status']) => {
    const pending = updateRepair.mutateAsync({
      repairId: repair.id,
      status,
    })
    toast.promise(pending, {
      loading: 'Updating repair...',
      success: `Repair marked ${repairStatusLabel(status).toLowerCase()}.`,
      error: 'Could not update this repair. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
    if (status === 'completed' && canNotify) setNotify(true)
  }

  const handlePrintSlip = () => {
    setIsPrinting(true)
    const pending = printRepairDocument(repair.id).finally(() =>
      setIsPrinting(false),
    )
    toast.promise(pending, {
      loading: 'Preparing the repair slip...',
      success: 'Slip ready — choose "Save as PDF" to download it.',
      error: 'Could not prepare this slip. Please try again.',
    })
  }

  const handlePrint = () => {
    setIsPrinting(true)
    const pending = printInvoiceDocument(repair.invoiceId).finally(() =>
      setIsPrinting(false),
    )
    toast.promise(pending, {
      loading: 'Preparing the repair invoice...',
      success: 'Invoice ready — choose "Save as PDF" to download it.',
      error: 'Could not prepare this invoice. Please try again.',
    })
  }

  return (
    <div className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{repair.reason}</p>
          <p className="text-xs text-muted-foreground">
            Reported {repair.reportedOn}
            {` — REP-${repair.invoiceNumber}`}
            {repair.charge > 0 &&
              ` · ${currencyFormatter.format(repair.charge)}${
                // The balance belongs to the shared invoice, not this garment.
                repair.balanceDue > 0 && repair.balanceDue < repair.invoiceTotal
                  ? ` (${currencyFormatter.format(repair.balanceDue)} due on invoice)`
                  : ''
              }`}
          </p>
          {repair.status === 'received' && (
            <p className="text-xs text-muted-foreground">
              Handed over
              {repair.receivedAt
                ? ` ${new Date(repair.receivedAt).toLocaleDateString()}`
                : ''}
            </p>
          )}
          {repair.fixedMeasurementId && (
            <p className="text-xs text-muted-foreground">
              Measurement fix recorded for future orders.
            </p>
          )}
          {repair.notes && (
            <p className="mt-1 text-xs text-muted-foreground">{repair.notes}</p>
          )}
        </div>
        <Badge variant={finished ? 'outline' : 'secondary'}>
          {repairStatusLabel(repair.status)}
        </Badge>
      </div>

      <div className="flex flex-wrap justify-end gap-1">
        {!finished && (
          <>
            <RoleGuard role="sales">
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-auto px-2"
                disabled={updateRepair.isPending}
                onClick={() => void setStatus('cancelled')}
              >
                Cancel Repair
              </Button>
            </RoleGuard>
            <RoleGuard role="production">
              {repair.status === 'open' && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 w-auto px-2"
                  disabled={updateRepair.isPending}
                  onClick={() => void setStatus('in_progress')}
                >
                  Start
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-auto px-2"
                disabled={updateRepair.isPending}
                onClick={() => void setStatus('completed')}
              >
                Mark Ready
              </Button>
            </RoleGuard>
          </>
        )}
        {repair.status === 'completed' && (
          <PermissionGuard method="POST" path="/invoices/:id/notifications">
            <Button size="sm" variant="ghost" onClick={() => setNotify(true)}>
              Notify ready for pickup
            </Button>
          </PermissionGuard>
        )}
        {repair.status === 'completed' && (
          <PermissionGuard method="POST" path="/repairs/:repairId/receive">
            <Button
              size="sm"
              variant="ghost"
              className="h-8 w-auto px-2"
              onClick={() => setReceiveOpen(true)}
            >
              Mark as Collected
            </Button>
          </PermissionGuard>
        )}
        <PermissionGuard method="GET" path="/invoices/:id/document">
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-auto px-2"
            disabled={isPrinting}
            onClick={handlePrint}
          >
            Print invoice
          </Button>
        </PermissionGuard>
        <Button
          size="sm"
          variant="ghost"
          className="h-8 w-auto px-2"
          disabled={isPrinting}
          onClick={handlePrintSlip}
        >
          Print slip
        </Button>
      </div>

      <ReceiveRepairDialog
        repair={receiveOpen ? asListItem(repair) : null}
        onOpenChange={(open) => !open && setReceiveOpen(false)}
      />
      <PermissionGuard method="POST" path="/invoices/:id/notifications">
        <NotificationDialog
          invoiceId={notify ? order.invoiceId : null}
          repairId={repair.id}
          kind="invoice_ready"
          onClose={() => setNotify(false)}
        />
      </PermissionGuard>
    </div>
  )
}
