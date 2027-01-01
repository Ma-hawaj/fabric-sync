import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { Order } from '@/features/orders/types/orders'
import { useCancellation, useReturns } from '../hooks/use-returns'
import { CancelOrderDialog } from './cancel-order-dialog'
import { ReturnDialog } from './return-dialog'
import { RefundDialog } from './returns-panel'
import { eligibleLines } from '../lib/return-schema'
import type { ReturnContext } from '../types/returns'

type ResolvableOrder = Pick<Order, 'id' | 'invoiceId' | 'status' | 'outcome'>

/** A collected order is returned; one still in the shop is cancelled. */
export function OrderResolutionActions({ order }: { order: ResolvableOrder }) {
  const [open, setOpen] = useState(false)
  if (order.outcome === 'cancelled' || order.outcome === 'returned') return null
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {order.status === 'collected' ? 'Return Order' : 'Cancel Order'}
      </Button>
      <OrderResolutionDialog
        order={open ? order : null}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

/**
 * Returns or cancels an order, open while `order` is set. Which of the two is
 * settled when it opens, so a refetch behind it can't swap the form.
 */
export function OrderResolutionDialog({
  order,
  onClose,
}: {
  order: ResolvableOrder | null
  onClose: () => void
}) {
  return order ? (
    <OrderResolution key={order.id} order={order} onClose={onClose} />
  ) : null
}

function OrderResolution({
  order,
  onClose,
}: {
  order: ResolvableOrder
  onClose: () => void
}) {
  const [kind] = useState(order.status === 'collected' ? 'return' : 'cancel')
  const returns = useReturns(kind === 'return' ? order.invoiceId : null)
  const cancellation = useCancellation(kind === 'cancel' ? order.id : null)
  if (kind === 'return' && returns.data)
    return (
      <ReturnDialog
        invoiceId={order.invoiceId}
        orderId={order.id}
        context={returns.data}
        onClose={onClose}
      />
    )
  if (kind === 'cancel' && cancellation.data)
    return <CancelOrderDialog context={cancellation.data} onClose={onClose} />
  const query = kind === 'return' ? returns : cancellation
  return (
    <AdjustmentLoadingDialog
      title={
        kind === 'return' ? 'Return Order & Refund' : 'Cancel Order & Refund'
      }
      isError={query.isError}
      onRetry={() => void query.refetch()}
      onClose={onClose}
    />
  )
}

/** Returns lines of an invoice, or refunds its credit, from outside its page. */
export function InvoiceAdjustmentDialog({
  invoiceId,
  action,
  onClose,
}: {
  invoiceId: string
  action: 'return' | 'refund'
  onClose: () => void
}) {
  const returns = useReturns(invoiceId)
  const title = action === 'return' ? 'Return & Refund' : 'Record Refund'
  if (!returns.data)
    return (
      <AdjustmentLoadingDialog
        title={title}
        isError={returns.isError}
        onRetry={() => void returns.refetch()}
        onClose={onClose}
      />
    )
  return (
    <LoadedInvoiceAdjustment
      invoiceId={invoiceId}
      action={action}
      title={title}
      context={returns.data}
      onClose={onClose}
    />
  )
}

function LoadedInvoiceAdjustment({
  invoiceId,
  action,
  title,
  context,
  onClose,
}: {
  invoiceId: string
  action: 'return' | 'refund'
  title: string
  context: ReturnContext
  onClose: () => void
}) {
  // The notice gives way to the form once a refetch finds something to return,
  // since a cached context can be out of date. The form then stays: saving
  // refreshes the context before it closes, and must not swap it back.
  const available =
    action === 'return'
      ? eligibleLines(context.lines).length > 0
      : context.settlement.refundDue > 0
  const [formOpened, setFormOpened] = useState(available)
  if (available && !formOpened) setFormOpened(true)
  if (!available && !formOpened)
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {action === 'return'
                ? 'Nothing on this invoice can be returned. Only collected items that have not been returned yet can be.'
                : 'This invoice has no credit left to refund.'}
            </DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )
  return action === 'return' ? (
    <ReturnDialog invoiceId={invoiceId} context={context} onClose={onClose} />
  ) : (
    <RefundDialog invoiceId={invoiceId} context={context} onClose={onClose} />
  )
}

function AdjustmentLoadingDialog({
  title,
  isError,
  onRetry,
  onClose,
}: {
  title: string
  isError: boolean
  onRetry: () => void
  onClose: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {isError
              ? 'Could not load the current invoice balance.'
              : 'Loading order and refund details...'}
          </DialogDescription>
        </DialogHeader>
        {isError && (
          <Button variant="outline" onClick={onRetry}>
            Retry
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}
