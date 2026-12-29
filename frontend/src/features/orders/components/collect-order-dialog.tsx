import * as React from 'react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  TakenAtField,
  useTakenAt,
} from '@/features/branch-closing/components/taken-at-field'
import { branchDayMessage } from '@/features/branch-closing/lib/branch-day'
import { ApiError } from '@/lib/api'
import { CURRENCY } from '@/lib/currency'
import { SplitPaymentFields } from '@/features/invoices/components/split-payment-fields'
import { useSplitPayments } from '@/features/invoices/hooks/use-split-payments'
import { useCollectOrder } from '../hooks/use-collect-order'
import type { Order } from '../types/orders'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

interface CollectOrderDialogProps {
  order: Order | null
  onOpenChange: (open: boolean) => void
}

export function CollectOrderDialog({
  order,
  onOpenChange,
}: CollectOrderDialogProps) {
  const collectOrder = useCollectOrder()
  // Starts with the whole remaining balance — staff collecting the last order
  // usually settle everything, and a partial pickup just edits it down.
  const payments = useSplitPayments(order?.id, order?.invoiceBalanceDue ?? 0)
  const takenAt = useTakenAt()
  React.useEffect(() => takenAt.reset(), [order?.id])

  const canConfirm = order && payments.valid && !collectOrder.isPending

  const handleConfirm = async () => {
    if (!order || !canConfirm) return

    const pending = collectOrder.mutateAsync({
      orderId: order.id,
      payments: payments.payments,
      branchId: payments.total > 0 ? takenAt.branchId : null,
    })
    toast.promise(pending, {
      loading: 'Marking order collected...',
      success:
        payments.total > 0
          ? 'Order marked collected and payment recorded.'
          : 'Order marked collected.',
      error: (error) =>
        branchDayMessage(error) ??
        (error instanceof ApiError && error.status === 400
          ? error.message
          : 'Could not update this order. Please try again.'),
    })

    try {
      await pending
    } catch {
      return
    }
    onOpenChange(false)
  }

  return (
    <Dialog
      open={order !== null}
      onOpenChange={(open) => !open && onOpenChange(false)}
    >
      <DialogContent>
        {order && (
          <>
            <DialogHeader>
              <DialogTitle>Mark Order Collected</DialogTitle>
              <DialogDescription>
                {order.customerName} — {order.material}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Invoice Total</span>
                <span>{currencyFormatter.format(order.invoiceTotalPrice)}</span>
              </div>
              {order.invoiceGiftCardRedeemed > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    Paid by gift card
                  </span>
                  <span>
                    {currencyFormatter.format(order.invoiceGiftCardRedeemed)}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">Already Paid</span>
                <span>{currencyFormatter.format(order.invoiceAmountPaid)}</span>
              </div>
              <div className="flex justify-between font-semibold">
                <span>Remaining Balance</span>
                <span>{currencyFormatter.format(order.invoiceBalanceDue)}</span>
              </div>
            </div>

            <SplitPaymentFields
              idPrefix="pickup"
              payments={payments}
              disabled={collectOrder.isPending}
            />
            {payments.total > 0 && (
              <TakenAtField id="pickup-taken-at" takenAt={takenAt} />
            )}

            <p className="text-sm text-muted-foreground">
              {order.invoiceBalanceDue > 0
                ? 'Leave the amount empty to collect with no payment. The invoice is settled in full once every order on it has been collected and the balance reaches zero.'
                : 'This invoice is already fully paid — this just collects the garment.'}
            </p>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={collectOrder.isPending}
              >
                Cancel
              </Button>
              <Button onClick={handleConfirm} disabled={!canConfirm}>
                Confirm Collected
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
