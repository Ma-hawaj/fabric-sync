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
import { repairGarmentLabel } from '../lib/order-tracking'
import { useReceiveRepair } from '../hooks/use-receive-repair'
import type { RepairListItem } from '../types/orders'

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
  // Starts with what is still owed on the repair invoice (VAT included) —
  // staff usually take exactly that, and a free rework takes no payment.
  const payments = useSplitPayments(repair?.id, repair?.balanceDue ?? 0)
  const takenAt = useTakenAt()
  React.useEffect(() => takenAt.reset(), [repair?.id])

  const canConfirm =
    repair &&
    repair.status === 'completed' &&
    payments.valid &&
    !receiveRepair.isPending

  const handleConfirm = async () => {
    if (!repair || !canConfirm) return

    const pending = receiveRepair.mutateAsync({
      repairId: repair.id,
      payments: payments.payments,
      branchId: payments.total > 0 ? takenAt.branchId : null,
    })
    toast.promise(pending, {
      loading: 'Marking repair collected...',
      success:
        payments.total > 0
          ? 'Repair collected and payment recorded.'
          : 'Repair collected.',
      error: (error) =>
        branchDayMessage(error) ??
        (error instanceof ApiError && error.status === 400
          ? error.message
          : 'Could not collect this repair. Please try again.'),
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
                {repair.customerName} — {repairGarmentLabel(repair)} ·{' '}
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

            <SplitPaymentFields
              idPrefix="repair"
              payments={payments}
              disabled={receiveRepair.isPending}
            />
            {payments.total > 0 && (
              <TakenAtField id="repair-taken-at" takenAt={takenAt} />
            )}

            {repair.balanceDue > 0 && (
              <p className="text-sm text-muted-foreground">
                Recorded on the repair invoice. Leave the amount empty to hand
                the garment over and collect the balance later.
              </p>
            )}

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
