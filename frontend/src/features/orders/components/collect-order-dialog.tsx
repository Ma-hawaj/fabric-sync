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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Field, FieldError } from '@/components/ui/field'
import {
  TakenAtField,
  useTakenAt,
} from '@/features/branch-closing/components/taken-at-field'
import { branchDayMessage } from '@/features/branch-closing/lib/branch-day'
import { CURRENCY } from '@/lib/currency'
import { useCollectOrder } from '../hooks/use-collect-order'
import type { Order, PaymentType } from '../types/orders'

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

interface CollectOrderDialogProps {
  order: Order | null
  onOpenChange: (open: boolean) => void
}

export function CollectOrderDialog({
  order,
  onOpenChange,
}: CollectOrderDialogProps) {
  const collectOrder = useCollectOrder()
  const [amount, setAmount] = useState('')
  const [paymentType, setPaymentType] = useState<PaymentType | ''>('')
  const takenAt = useTakenAt()

  // Prefill this pickup with the whole remaining balance — staff collecting
  // the last order usually settle everything, and a partial pickup just edits
  // the figure down.
  React.useEffect(() => {
    setAmount(
      order && order.invoiceBalanceDue > 0
        ? String(order.invoiceBalanceDue)
        : '',
    )
    setPaymentType('')
    takenAt.reset()
  }, [order?.id])

  const parsedAmount = amount === '' ? 0 : Number(amount)
  const amountValid =
    amount === '' || (!Number.isNaN(parsedAmount) && parsedAmount >= 0)
  const overBalance =
    amountValid && order ? parsedAmount - order.invoiceBalanceDue > 1e-9 : false
  const needsMethod = parsedAmount > 0

  const canConfirm =
    order &&
    amountValid &&
    !overBalance &&
    (!needsMethod || paymentType) &&
    !collectOrder.isPending

  const handleConfirm = async () => {
    if (!order || !canConfirm) return

    const pending = collectOrder.mutateAsync({
      orderId: order.id,
      amount: parsedAmount,
      paymentType: needsMethod ? (paymentType as PaymentType) : null,
      branchId: needsMethod ? takenAt.branchId : null,
    })
    toast.promise(pending, {
      loading: 'Marking order collected...',
      success:
        parsedAmount > 0
          ? 'Order marked collected and payment recorded.'
          : 'Order marked collected.',
      error: (error) =>
        branchDayMessage(error) ??
        'Could not update this order. Please try again.',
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

            <Field data-invalid={!amountValid || overBalance}>
              <Label htmlFor="pickup-amount">Collected Now ({CURRENCY})</Label>
              <Input
                id="pickup-amount"
                inputMode="decimal"
                placeholder="0.000"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              <FieldError
                errors={
                  !amountValid
                    ? [{ message: 'Enter a valid amount.' }]
                    : overBalance
                      ? [
                          {
                            message:
                              'More than the invoice\u2019s remaining balance.',
                          },
                        ]
                      : []
                }
              />
            </Field>

            {needsMethod && (
              <div className="space-y-1">
                <Label htmlFor="pickup-payment-type">Payment Method</Label>
                <Select
                  items={paymentTypeOptions}
                  value={paymentType}
                  onValueChange={(value: PaymentType) => setPaymentType(value)}
                >
                  <SelectTrigger id="pickup-payment-type" className="w-full">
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
            {needsMethod && (
              <TakenAtField id="pickup-taken-at" takenAt={takenAt} />
            )}

            <p className="text-sm text-muted-foreground">
              {order.invoiceBalanceDue > 0
                ? 'The invoice is settled in full once every order on it has been collected and the balance reaches zero.'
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
