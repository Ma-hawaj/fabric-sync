import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useChangeReadiness } from '@/features/notifications/hooks/use-change-readiness'
import type { Order } from '../types/orders'

/** Lets a manager reverse a collection recorded by mistake. */
export function UndoCollectionButton({ order }: { order: Order }) {
  if (order.status !== 'collected' || order.outcome !== 'active') return null
  return (
    <PermissionGuard method="POST" path="/orders/:id/undo-collection">
      <UndoCollection order={order} />
    </PermissionGuard>
  )
}

function UndoCollection({ order }: { order: Order }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const mutation = useChangeReadiness()
  const label = `ORD-${order.orderNumber}`

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          mutation.reset()
          setReason('')
          setOpen(true)
        }}
      >
        Undo Collection
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => !mutation.isPending && setOpen(next)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Undo collection of {label}?</DialogTitle>
            <DialogDescription>
              The order goes back to ready, or to production if it was not
              ready. Other orders on the invoice are not changed.
            </DialogDescription>
          </DialogHeader>
          {order.invoiceAmountPaid > 0 && (
            <p className="text-sm">
              Payments stay as recorded. If one was entered by mistake, correct
              it on{' '}
              <Link
                to="/invoices/$invoiceId"
                params={{ invoiceId: order.invoiceId }}
                className="underline"
              >
                INV-{order.invoiceNumber}
              </Link>
              .
            </p>
          )}
          <label className="space-y-2 text-sm">
            Reason
            <textarea
              value={reason}
              maxLength={1000}
              onChange={(event) => setReason(event.target.value)}
              className="block min-h-24 w-full rounded border p-2"
            />
          </label>
          {mutation.error && (
            <p role="alert" className="text-sm text-destructive">
              {mutation.error.message}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={mutation.isPending}
            >
              Cancel
            </Button>
            <Button
              onClick={() =>
                mutation.mutate(
                  {
                    id: order.id,
                    scope: 'orders',
                    action: 'undo-collection',
                    body: { reason: reason.trim() },
                  },
                  {
                    onSuccess: () => {
                      setOpen(false)
                      toast.success(`${label} is no longer marked collected.`)
                    },
                  },
                )
              }
              disabled={mutation.isPending || !reason.trim()}
            >
              {mutation.isPending ? 'Saving…' : 'Undo Collection'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
