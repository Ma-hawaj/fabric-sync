import { RoleGuard } from '@/components/role-guard'
import { PermissionGuard } from '@/components/permission-guard'
import * as React from 'react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CURRENCY } from '@/lib/currency'
import { ApiError } from '@/lib/api'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { PRODUCTION_FILTERS } from '@/features/locations/lib/location-filters'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { useUsers } from '@/features/users/hooks/use-users'
import { UserAvatar } from '@/features/users/components/user-avatar'
import type { Location } from '@/features/locations/types/location'
import { useOrderStages } from '@/features/order-stages/hooks/use-order-stages'
import {
  assignableUsers,
  isRepairFinished,
  repairStatusLabel,
  stageBadgeVariant,
  stageLockedReason,
  stageStatusLabel,
  stageTimingLabel,
} from '../lib/order-tracking'
import { useSetAssignee } from '../hooks/use-set-assignee'
import { useSetOrderStage } from '../hooks/use-set-order-stage'
import { useUpdateOrder } from '../hooks/use-update-order'
import { useUpdateRepair } from '../hooks/use-update-repair'
import { printInvoiceDocument } from '@/features/invoices/lib/print-invoice'
import { printRepairDocument } from '../lib/print-repair'
import { ReceiveRepairDialog } from './receive-repair-dialog'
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

// Base UI's Select reserves the empty string, so "nobody assigned" needs a
// real sentinel value rather than ''.
const UNASSIGNED = '__unassigned__'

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
        <h3 className="text-sm font-semibold">Production</h3>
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
  if (stages.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No stages are configured. Add one on the Order Stages page.
      </p>
    )
  }

  return (
    <ul className="space-y-2">
      {stages.map((stage) => (
        <StageRow key={stage.stageId} order={order} stage={stage} />
      ))}
    </ul>
  )
}

function StageRow({ order, stage }: { order: Order; stage: OrderStageEntry }) {
  const setStage = useSetOrderStage()

  // A delivery goes where the customer collects — the invoice's receiving
  // branch, riding along on the order — so there is no destination picker.
  // The backend still requires a location id, hence the guard on Done below.
  const needsDestination =
    stage.requiresDelivery && stage.applicable && stage.status !== 'done'
  const destinationId = order.receivingLocationId

  // Stages are worked strictly in order: a stage waits on every earlier
  // applicable stage, and a recorded one can only be reopened newest-first.
  // The backend enforces the same rule, so this is display gating — the 400
  // branch below covers races (e.g. two tabs) that slip past it.
  const lockReason = stageLockedReason(order.stages, stage.stageId)
  const locked = lockReason !== null

  const record = async (
    status: OrderStageEntry['status'],
    locationId?: string,
  ) => {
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
          {locked && (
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
              <AssigneePicker order={order} stage={stage} />
            </PermissionGuard>
            {stage.status === 'pending' ? (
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
                    disabled={setStage.isPending || locked}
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
                  disabled={setStage.isPending || locked}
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

function AssigneePicker({
  order,
  stage,
}: {
  order: Order
  stage: OrderStageEntry
}) {
  const { data: users = [] } = useUsers()
  const { data: catalog = [] } = useOrderStages()
  const setAssignee = useSetAssignee()

  const workerIds = React.useMemo(
    () => catalog.find((entry) => entry.id === stage.stageId)?.workerIds ?? [],
    [catalog, stage.stageId],
  )
  const options = React.useMemo(
    () =>
      assignableUsers(users, workerIds, stage.assigneeId).map((user) => ({
        value: user.id,
        label: user.name,
        user,
      })),
    [users, workerIds, stage.assigneeId],
  )
  const noStaff = options.length === 0 && !stage.assigneeId

  const handleChange = async (value: string) => {
    const assigneeId = value === UNASSIGNED ? undefined : value
    const pending = setAssignee.mutateAsync({
      orderId: order.id,
      stageId: stage.stageId,
      assigneeId,
    })
    toast.promise(pending, {
      loading: 'Updating assignee...',
      success: assigneeId
        ? `${stage.name} assigned to ${options.find((option) => option.value === assigneeId)?.label ?? 'someone'}.`
        : `${stage.name} was unassigned.`,
      error: 'Could not update the assignee. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
  }

  if (noStaff) {
    return (
      <span
        className="px-2 text-xs text-muted-foreground"
        title={`Nobody can do ${stage.name} yet. Add staff to it on the Order Stages page.`}
      >
        No staff set up
      </span>
    )
  }

  return (
    <Select
      items={[{ value: UNASSIGNED, label: 'Unassigned' }, ...options]}
      value={stage.assigneeId ?? UNASSIGNED}
      onValueChange={(value) => void handleChange(value ?? UNASSIGNED)}
    >
      <SelectTrigger
        id={`assignee-${stage.stageId}`}
        size="sm"
        className="h-8 w-auto max-w-[9rem]"
      >
        <SelectValue placeholder="Unassigned" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
        {options.map((option) => {
          // The trigger mirrors the selected item's content in a ~9rem
          // clamp, so items stay avatar + name only; email, roles and
          // groups ride along as a hover tooltip instead.
          const details = [
            option.user.email,
            ...option.user.roles,
            ...option.user.groups,
          ].filter(Boolean)
          return (
            <SelectItem
              key={option.value}
              value={option.value}
              title={details.length > 0 ? details.join(' · ') : undefined}
            >
              <UserAvatar user={option.user} />
              <span className="truncate">{option.label}</span>
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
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
    invoiceId: order.invoiceId,
    invoiceNumber: order.invoiceNumber,
    repairInvoiceId: item.invoiceId,
    repairInvoiceNumber: item.invoiceNumber,
    customerName: order.customerName,
    customerMobile: order.customerMobile,
    material: order.material,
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
      orderId: order.id,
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
    const pending = printRepairDocument(order.id, repair.id).finally(() =>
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
          <PermissionGuard
            method="POST"
            path="/orders/:id/repairs/:repairId/receive"
          >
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
