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
import {
  TakenAtField,
  useTakenAt,
} from '@/features/branch-closing/components/taken-at-field'
import { branchDayMessage } from '@/features/branch-closing/lib/branch-day'
import { CURRENCY } from '@/lib/currency'
import { useReceiveRepair } from '../hooks/use-receive-repair'
import { parsePaidAmount, RepairPaymentFields } from './repair-payment-fields'
import type { PaymentType, RepairListItem } from '../types/orders'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

interface ReceiveRepairDialogProps {
  repair: RepairListItem | null
  onOpenChange: (open: boolean) => void
}

export function ReceiveRepairDialog({
  repair,
  onOpenChange,
}: ReceiveRepairDialogProps) {
  const receiveRepair = useReceiveRepair()
  const [amount, setAmount] = useState('')
  const [paymentType, setPaymentType] = useState<PaymentType | ''>('')
  const takenAt = useTakenAt()

  // Prefill with what is still owed on the repair invoice (VAT included) —
  // staff collecting for the repair usually take exactly that, and a free
  // rework just confirms with zero.
  React.useEffect(() => {
    setAmount(repair && repair.balanceDue > 0 ? String(repair.balanceDue) : '')
    setPaymentType('')
    takenAt.reset()
  }, [repair?.id])

  const {
    parsed: parsedAmount,
    valid: amountValid,
    needsMethod,
  } = parsePaidAmount(amount)

  const canConfirm =
    repair &&
    repair.status === 'completed' &&
    amountValid &&
    (!needsMethod || paymentType) &&
    !receiveRepair.isPending

  const handleConfirm = async () => {
    if (!repair || !canConfirm) return

    const pending = receiveRepair.mutateAsync({
      orderId: repair.orderId,
      repairId: repair.id,
      amount: parsedAmount,
      paymentType: needsMethod ? (paymentType as PaymentType) : null,
      branchId: needsMethod ? takenAt.branchId : null,
    })
    toast.promise(pending, {
      loading: 'Marking repair collected...',
      success:
        parsedAmount > 0
          ? 'Repair collected and payment recorded.'
          : 'Repair collected.',
      error: (error) =>
        branchDayMessage(error) ??
        'Could not collect this repair. Please try again.',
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
      open={repair !== null}
      onOpenChange={(open) => !open && onOpenChange(false)}
    >
      <DialogContent>
        {repair && (
          <>
            <DialogHeader>
              <DialogTitle>Mark as Collected</DialogTitle>
              <DialogDescription>
                {repair.customerName} — ORD-{repair.orderNumber} ·{' '}
                {repair.reason}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  Invoice REP-{repair.repairInvoiceNumber} (VAT included)
                </span>
                <span>{currencyFormatter.format(repair.invoiceTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Balance due</span>
                <span>{currencyFormatter.format(repair.balanceDue)}</span>
              </div>
            </div>

            <RepairPaymentFields
              idPrefix="repair"
              label="Collected Now"
              amount={amount}
              onAmountChange={setAmount}
              paymentType={paymentType}
              onPaymentTypeChange={setPaymentType}
            />
            {needsMethod && (
              <TakenAtField id="repair-taken-at" takenAt={takenAt} />
            )}

            <p className="text-sm text-muted-foreground">
              Recorded as a payment on the repair invoice. Leave the amount
              empty to hand the garment over and collect the balance later.
            </p>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={receiveRepair.isPending}
              >
                Cancel
              </Button>
              <Button onClick={handleConfirm} disabled={!canConfirm}>
                Mark as Collected
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
