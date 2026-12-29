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
import { useCollectInvoice } from '../hooks/use-collect-invoice'
import { useSplitPayments } from '../hooks/use-split-payments'
import { SplitPaymentFields } from './split-payment-fields'
import type { Invoice } from '../types/invoices'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

interface CollectInvoiceDialogProps {
  invoice: Invoice | null
  onOpenChange: (open: boolean) => void
}

export function CollectInvoiceDialog({
  invoice,
  onOpenChange,
}: CollectInvoiceDialogProps) {
  const collectInvoice = useCollectInvoice()
  const payments = useSplitPayments(invoice?.id, invoice?.balanceDue ?? 0)
  const takenAt = useTakenAt()
  React.useEffect(() => takenAt.reset(), [invoice?.id])

  // No money changes hands when nothing is left to pay. Otherwise this settles
  // the invoice, so the payments have to cover the whole balance.
  const needsPayment = (invoice?.balanceDue ?? 0) > 0
  const canConfirm =
    invoice &&
    (!needsPayment || (payments.valid && payments.remaining === 0)) &&
    !collectInvoice.isPending

  const handleConfirm = async () => {
    if (!invoice || !canConfirm) return

    const pending = collectInvoice.mutateAsync({
      invoiceId: invoice.id,
      payments: needsPayment ? payments.payments : [],
      branchId: needsPayment ? takenAt.branchId : null,
    })
    toast.promise(pending, {
      loading: 'Marking invoice collected...',
      success: needsPayment
        ? 'Invoice marked collected and settled.'
        : 'Invoice marked collected.',
      error: (error) =>
        branchDayMessage(error) ??
        (error instanceof ApiError && error.status === 400
          ? error.message
          : 'Could not update this invoice. Please try again.'),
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
      open={invoice !== null}
      onOpenChange={(open) => !open && onOpenChange(false)}
    >
      <DialogContent>
        {invoice && (
          <>
            <DialogHeader>
              <DialogTitle>Mark Invoice Collected</DialogTitle>
              <DialogDescription>
                {invoice.customers.map((c) => c.name).join(', ')} —{' '}
                {invoice.materials.join(', ')}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Invoice Total</span>
                <span>{currencyFormatter.format(invoice.totalPrice)}</span>
              </div>
              {invoice.amountCredited > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    Return / cancellation credits
                  </span>
                  <span>
                    {currencyFormatter.format(-invoice.amountCredited)}
                  </span>
                </div>
              )}
              {invoice.giftCardRedeemed > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    Paid by gift card
                  </span>
                  <span>
                    {currencyFormatter.format(invoice.giftCardRedeemed)}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">Net paid</span>
                <span>{currencyFormatter.format(invoice.amountPaid)}</span>
              </div>
              <div className="flex justify-between font-semibold">
                <span>Remaining Balance</span>
                <span>{currencyFormatter.format(invoice.balanceDue)}</span>
              </div>
            </div>

            <p className="text-sm text-muted-foreground">
              {invoice.collected
                ? 'Every order on this invoice is already collected — this only settles the remaining balance.'
                : needsPayment
                  ? 'Marks every order on this invoice collected and settles the remaining balance in full. Add a payment for each method the customer uses.'
                  : 'This invoice is already fully paid — this just collects every order on it.'}
            </p>

            <SplitPaymentFields
              idPrefix="invoice-final"
              payments={payments}
              disabled={collectInvoice.isPending}
            />
            {payments.total > 0 && (
              <TakenAtField id="invoice-taken-at" takenAt={takenAt} />
            )}

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={collectInvoice.isPending}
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
