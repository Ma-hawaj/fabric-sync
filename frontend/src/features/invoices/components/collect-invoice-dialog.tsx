import * as React from 'react'
import { useState } from 'react'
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
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  TakenAtField,
  useTakenAt,
} from '@/features/branch-closing/components/taken-at-field'
import { branchDayMessage } from '@/features/branch-closing/lib/branch-day'
import { CURRENCY } from '@/lib/currency'
import { useCollectInvoice } from '../hooks/use-collect-invoice'
import type { Invoice, PaymentType } from '../types/invoices'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

const paymentTypeOptions: { value: PaymentType; label: string }[] = [
  { value: 'benefit', label: 'Benefit' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'coupon', label: 'Coupon' },
]

interface CollectInvoiceDialogProps {
  invoice: Invoice | null
  onOpenChange: (open: boolean) => void
}

export function CollectInvoiceDialog({
  invoice,
  onOpenChange,
}: CollectInvoiceDialogProps) {
  const collectInvoice = useCollectInvoice()
  const [paymentType, setPaymentType] = useState<PaymentType | ''>('')
  const takenAt = useTakenAt()

  React.useEffect(() => {
    setPaymentType('')
    takenAt.reset()
  }, [invoice?.id])

  // No money changes hands when nothing is left to pay — the method picker
  // stays hidden and the request carries a null payment type.
  const needsPayment = (invoice?.balanceDue ?? 0) > 0
  const canConfirm =
    invoice && (!needsPayment || paymentType) && !collectInvoice.isPending

  const handleConfirm = async () => {
    if (!invoice || !canConfirm) return

    const pending = collectInvoice.mutateAsync({
      invoiceId: invoice.id,
      paymentType: needsPayment ? (paymentType as PaymentType) : null,
      branchId: needsPayment ? takenAt.branchId : null,
    })
    toast.promise(pending, {
      loading: 'Marking invoice collected...',
      success: needsPayment
        ? 'Invoice marked collected and settled.'
        : 'Invoice marked collected.',
      error: (error) =>
        branchDayMessage(error) ??
        'Could not update this invoice. Please try again.',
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
                  ? 'Marks every order on this invoice collected and settles the remaining balance in full using the payment method below.'
                  : 'This invoice is already fully paid — this just collects every order on it.'}
            </p>

            {needsPayment && (
              <div className="space-y-1">
                <Label htmlFor="invoice-final-payment-type">
                  Final Payment Method
                </Label>
                <Select
                  items={paymentTypeOptions}
                  value={paymentType}
                  onValueChange={(value: PaymentType) => setPaymentType(value)}
                >
                  <SelectTrigger
                    id="invoice-final-payment-type"
                    className="w-full"
                  >
                    <SelectValue placeholder="Select payment method..." />
                  </SelectTrigger>
                  <SelectContent>
                    {paymentTypeOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {needsPayment && (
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
