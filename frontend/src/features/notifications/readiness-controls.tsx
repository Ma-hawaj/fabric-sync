import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { StatusBadge } from '@/components/status-badge'
import type { StatusTone } from '@/components/status-badge'
import { StaffName } from '@/features/users/components/staff-name'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { NotificationDialog } from './notification-dialog'
import { useChangeReadiness } from './hooks/use-change-readiness'

export interface ReadinessFields {
  collectionMethod?: string
  readinessStatus?: string
  readyOrderCount?: number
  pendingOrderCount?: number
  readinessGeneration?: number
}
export const readinessLabels: Record<string, string> = {
  not_applicable: 'Not applicable',
  collected: 'Collected',
  ready: 'Ready for pickup',
  partially_ready: 'Partially ready',
  in_progress: 'In progress',
}
export function readinessLabel(status: string, collectionMethod?: string) {
  return status === 'ready' && collectionMethod === 'delivery'
    ? 'Ready for delivery'
    : (readinessLabels[status] ?? status)
}
const readinessTones: Record<string, StatusTone> = {
  collected: 'success',
  ready: 'success',
  partially_ready: 'warning',
  in_progress: 'info',
}

export function ReadinessBadge({
  readinessStatus,
  readyOrderCount,
  pendingOrderCount,
  collectionMethod,
}: ReadinessFields) {
  if (!readinessStatus || readinessStatus === 'not_applicable') return null
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusBadge tone={readinessTones[readinessStatus] ?? 'neutral'}>
        {readinessLabel(readinessStatus, collectionMethod)}
      </StatusBadge>
      {readinessStatus !== 'collected' && (
        <span className="text-xs text-muted-foreground">
          {readyOrderCount ?? 0} ready · {pendingOrderCount ?? 0} in production
        </span>
      )}
    </span>
  )
}

/** What a "Mark ready" confirmation acts on: one order, or an invoice's remaining orders. */
export interface MarkReadyTarget {
  id: string
  invoiceId: string
  scope: 'orders' | 'invoices'
  collectionMethod?: string
}

/** Whether staff can mark this invoice's remaining orders ready from a list row. */
export function canMarkInvoiceReady(readinessStatus?: string) {
  return (
    readinessStatus === 'in_progress' || readinessStatus === 'partially_ready'
  )
}

/**
 * Whether staff can send an invoice's pickup notice. It can go out before
 * every order is ready; it then covers only the orders already ready.
 */
export function canNotifyInvoiceReady(
  invoice: Pick<ReadinessFields, 'readinessStatus' | 'collectionMethod'>,
) {
  return (
    invoice.collectionMethod !== 'delivery' &&
    (invoice.readinessStatus === 'ready' ||
      invoice.readinessStatus === 'partially_ready')
  )
}

/**
 * The "Confirm ready" dialog, open while `target` is set. Shared by the detail
 * pages' buttons and the invoices/orders table row actions. When the change
 * makes an invoice ready for pickup it follows up with the notification
 * preview, which outlives the confirmation itself — so keep this mounted.
 */
export function MarkReadyDialog({
  target,
  onClose,
  onBecameReady,
}: {
  target: MarkReadyTarget | null
  onClose: () => void
  /**
   * Replaces the built-in follow-up preview, for a caller that renders its own
   * so the preview survives the caller re-rendering into its "ready" state.
   */
  onBecameReady?: (target: MarkReadyTarget) => void
}) {
  const { user } = useAuth()
  const [confirmed, setConfirmed] = useState(false)
  const [notifyInvoiceId, setNotifyInvoiceId] = useState<string | null>(null)
  const mutation = useChangeReadiness()
  const delivery = target?.collectionMethod === 'delivery'
  const fulfilment = delivery ? 'delivery' : 'pickup'
  const canNotify =
    !delivery && canAccess(user, 'POST', '/invoices/:id/notifications')
  const close = () => {
    setConfirmed(false)
    mutation.reset()
    onClose()
  }
  return (
    <>
      <NotificationDialog
        key="ready-notification"
        invoiceId={notifyInvoiceId}
        kind="invoice_ready"
        onClose={() => setNotifyInvoiceId(null)}
      />
      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) close()
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`Confirm ready for ${fulfilment}`}</DialogTitle>
            <DialogDescription>
              {delivery
                ? 'Production and repairs will be checked before marking ready for delivery.'
                : 'Production, repairs, and delivery to the pickup branch will be checked before marking ready.'}
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={confirmed}
              disabled={mutation.isPending}
              onCheckedChange={setConfirmed}
            />
            {delivery
              ? 'I confirm the garments are ready for delivery.'
              : 'I confirm the garments are available at the pickup branch.'}
          </label>
          {mutation.error && (
            <p
              role="alert"
              className="whitespace-pre-wrap text-sm text-destructive"
            >
              {mutation.error.message}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={close}
              disabled={mutation.isPending}
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (!target) return
                mutation.mutate(
                  {
                    id: target.id,
                    scope: target.scope,
                    action: 'ready',
                    body: { confirmedAtPickupBranch: confirmed },
                  },
                  {
                    onSuccess: (result) => {
                      close()
                      if (!result.becameReady) return
                      if (onBecameReady) onBecameReady(target)
                      else if (canNotify) setNotifyInvoiceId(target.invoiceId)
                    },
                  },
                )
              }}
              disabled={mutation.isPending || !confirmed}
            >
              {mutation.isPending ? 'Saving…' : 'Confirm ready'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Sends a ready order back to production, open while `orderId` is set. */
export function ReopenProductionDialog({
  orderId,
  onClose,
}: {
  orderId: string | null
  onClose: () => void
}) {
  return orderId ? (
    <ReopenProduction key={orderId} orderId={orderId} onClose={onClose} />
  ) : null
}

function ReopenProduction({
  orderId,
  onClose,
}: {
  orderId: string
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const mutation = useChangeReadiness()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reopen production</DialogTitle>
          <DialogDescription>
            This clears readiness and requires a fresh confirmation.
          </DialogDescription>
        </DialogHeader>
        <label className="space-y-2 text-sm">
          Reason
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            className="block min-h-24 w-full rounded border p-2"
          />
        </label>
        {mutation.error && (
          <p
            role="alert"
            className="whitespace-pre-wrap text-sm text-destructive"
          >
            {mutation.error.message}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={onClose}
            disabled={mutation.isPending}
          >
            Cancel
          </Button>
          <Button
            onClick={() =>
              mutation.mutate(
                {
                  id: orderId,
                  scope: 'orders',
                  action: 'reopen',
                  body: { reason },
                },
                { onSuccess: onClose },
              )
            }
            disabled={mutation.isPending || !reason.trim()}
          >
            {mutation.isPending ? 'Saving…' : 'Reopen production'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface Props {
  collectionMethod?: string
  id: string
  invoiceId: string
  scope: 'orders' | 'invoices'
  status: string
  readyAt?: string | null
  readyBy?: string | null
}
export function ReadinessControls({
  id,
  invoiceId,
  scope,
  status,
  readyAt,
  readyBy,
  collectionMethod = 'pickup',
}: Props) {
  const { user } = useAuth()
  const delivery = collectionMethod === 'delivery'
  const fulfilment = delivery ? 'delivery' : 'pickup'
  const canNotify =
    !delivery && canAccess(user, 'POST', '/invoices/:id/notifications')
  const [readyOpen, setReadyOpen] = useState(false)
  const [reopenOpen, setReopenOpen] = useState(false)
  const [notify, setNotify] = useState(false)
  const reopening = scope === 'orders' && status === 'ready'
  if (
    !canAccess(user, 'POST', `/${scope}/:id/${reopening ? 'reopen' : 'ready'}`)
  )
    return null
  if (status === 'collected' || status === 'not_applicable') return null
  const notificationDialog = (
    <NotificationDialog
      key="ready-notification"
      invoiceId={notify ? invoiceId : null}
      kind="invoice_ready"
      onClose={() => setNotify(false)}
    />
  )
  if (scope === 'invoices' && status === 'ready' && !canNotify) return null
  if (scope === 'invoices' && status === 'ready')
    return (
      <>
        {notificationDialog}
        <Button variant="outline" onClick={() => setNotify(true)}>
          Notify ready for pickup
        </Button>
      </>
    )
  // A pickup notice can go out before every order is ready (an urgent
  // garment ahead of the rest); it covers only the orders already ready.
  const notifyEarly =
    canNotify &&
    ((scope === 'invoices' && status === 'partially_ready') ||
      (scope === 'orders' && status === 'ready'))
  return (
    <>
      {notificationDialog}
      <MarkReadyDialog
        target={readyOpen ? { id, invoiceId, scope, collectionMethod } : null}
        onClose={() => setReadyOpen(false)}
        onBecameReady={() => canNotify && setNotify(true)}
      />
      <Button
        variant="outline"
        onClick={() => {
          if (reopening) setReopenOpen(true)
          else setReadyOpen(true)
        }}
      >
        {reopening
          ? 'Reopen production'
          : scope === 'invoices'
            ? 'Mark remaining orders ready'
            : `Mark ready for ${fulfilment}`}
      </Button>
      {notifyEarly && (
        <Button variant="outline" onClick={() => setNotify(true)}>
          {scope === 'invoices'
            ? 'Notify ready orders'
            : 'Notify ready for pickup'}
        </Button>
      )}
      {readyAt && (
        <span className="text-xs text-muted-foreground">
          Ready {new Date(readyAt).toLocaleString()}
          {readyBy && (
            <>
              {' '}
              · <StaffName userId={readyBy} />
            </>
          )}
        </span>
      )}
      <ReopenProductionDialog
        orderId={reopenOpen ? id : null}
        onClose={() => setReopenOpen(false)}
      />
    </>
  )
}
