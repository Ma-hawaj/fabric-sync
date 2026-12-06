import * as React from 'react'
import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import {
  MeasurementFields,
  measurementFromSnapshot,
} from '@/features/customers/components/measurement-fields'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { MEASUREMENT_TYPES } from '@/features/customers/types/measurement-form'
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
import { Textarea } from '@/components/ui/textarea'
import { CURRENCY } from '@/lib/currency'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { useCreateRepair } from '../hooks/use-create-repair'
import { parsePaidAmount, RepairPaymentFields } from './repair-payment-fields'
import type { Order, OrderDetail, PaymentType } from '../types/orders'

interface ExtraGarment {
  order: Order
  reason: string
  charge: string
}

interface LogRepairDialogProps {
  order: OrderDetail | null
  onOpenChange: (open: boolean) => void
  open?: boolean
  orderPicker?: React.ReactNode
  actionLabel?: string
}

/**
 * The repair's invoice is sent like every other: staff see the preview first
 * and choose to send it. Staff who cannot send notifications skip straight past.
 */
function RepairInvoicePreview({
  invoiceId,
  onClose,
}: {
  invoiceId: string
  onClose: () => void
}) {
  const { user } = useAuth()
  const canNotify = canAccess(user, 'POST', '/invoices/:id/notifications')
  React.useEffect(() => {
    if (!canNotify) onClose()
  }, [canNotify, onClose])
  return canNotify ? (
    <NotificationDialog
      invoiceId={invoiceId}
      kind="invoice_created"
      onClose={onClose}
    />
  ) : null
}

export function LogRepairDialog({
  order,
  onOpenChange,
  open = order !== null,
  orderPicker,
  actionLabel = 'Log Repair',
}: LogRepairDialogProps) {
  const createRepair = useCreateRepair()
  const [previewInvoiceId, setPreviewInvoiceId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [charge, setCharge] = useState('')
  const [paid, setPaid] = useState('')
  const [paymentType, setPaymentType] = useState<PaymentType | ''>('')
  const [notes, setNotes] = useState('')
  const [extras, setExtras] = useState<ExtraGarment[]>([])
  const [updateMeasurement, setUpdateMeasurement] = useState(false)
  const [measurementError, setMeasurementError] = useState('')
  const form = useForm({
    defaultValues: {
      measurement: measurementFromSnapshot(order?.measurement ?? null),
    },
  })
  const resetMeasurement = form.reset

  React.useEffect(() => {
    setReason('')
    setCharge('')
    setPaid('')
    setPaymentType('')
    setNotes('')
    setExtras([])
    setUpdateMeasurement(false)
    setMeasurementError('')
    resetMeasurement({
      measurement: measurementFromSnapshot(order?.measurement ?? null),
    })
  }, [order?.id, resetMeasurement])

  const paidNow = parsePaidAmount(paid)
  const chargeNow =
    (charge === '' ? 0 : Number(charge)) +
    extras.reduce((sum, e) => sum + (e.charge === '' ? 0 : Number(e.charge)), 0)
  const extrasValid = extras.every((e) => e.reason.trim() !== '')
  const updateExtra = (index: number, patch: Partial<ExtraGarment>) =>
    setExtras((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    )
  const paymentValid =
    paidNow.valid &&
    (!paidNow.needsMethod || paymentType !== '') &&
    extrasValid &&
    paidNow.parsed <= chargeNow

  const handleConfirm = async () => {
    if (!order || !reason.trim() || createRepair.isPending || !paymentValid)
      return

    const measurement = form.state.values.measurement
    if (
      updateMeasurement &&
      (!MEASUREMENT_TYPES.includes(
        measurement.type as (typeof MEASUREMENT_TYPES)[number],
      ) ||
        !measurement.fit.trim())
    ) {
      setMeasurementError(
        'Choose a measurement type and enter a fit before saving.',
      )
      return
    }
    setMeasurementError('')
    const pending = createRepair.mutateAsync({
      items: [
        {
          orderId: order.id,
          measurement: updateMeasurement ? measurement : undefined,
          reason: reason.trim(),
          charge: charge === '' ? 0 : Number(charge),
          notes: notes.trim() || undefined,
        },
        ...extras.map((e) => ({
          orderId: e.order.id,
          reason: e.reason.trim(),
          charge: e.charge === '' ? 0 : Number(e.charge),
        })),
      ],
      amountPaid: paidNow.parsed,
      paymentType: paidNow.needsMethod
        ? (paymentType as PaymentType)
        : undefined,
    })
    toast.promise(pending, {
      loading: 'Logging repair...',
      success: 'Repair logged.',
      error: 'Could not log this repair. Please try again.',
    })

    let created
    try {
      created = await pending
    } catch {
      return
    }
    if (created.invoiceId) setPreviewInvoiceId(created.invoiceId)
    else onOpenChange(false)
  }

  const closePreview = React.useCallback(() => {
    setPreviewInvoiceId(null)
    onOpenChange(false)
  }, [onOpenChange])

  return (
    <>
      {previewInvoiceId && (
        <RepairInvoicePreview
          invoiceId={previewInvoiceId}
          onClose={closePreview}
        />
      )}
      <Dialog
        open={open && !previewInvoiceId}
        onOpenChange={(nextOpen) =>
          !nextOpen && !createRepair.isPending && onOpenChange(false)
        }
      >
        <DialogContent
          className={`flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden ${updateMeasurement ? 'sm:max-w-6xl' : 'sm:max-w-xl'}`}
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>{actionLabel}</DialogTitle>
            <DialogDescription>
              {order
                ? `ORD-${order.orderNumber} · ${order.customerName} — ${order.material}`
                : 'Select the garment that needs repair.'}
            </DialogDescription>
          </DialogHeader>

          <fieldset
            disabled={createRepair.isPending}
            className="min-h-0 min-w-0 space-y-4 overflow-y-auto px-1"
          >
            {orderPicker}
            {order && (
              <>
                <p className="text-sm text-muted-foreground">
                  The repair is tracked by its own record and status, so earlier
                  repairs on this order stay on record.
                </p>

                <div className="space-y-1">
                  <Label htmlFor="repair-reason">Reason</Label>
                  <Input
                    id="repair-reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="What needs putting right?"
                  />
                </div>

                {order.customerMobile && (
                  <div className="space-y-2 rounded-xl border p-4">
                    <Label htmlFor="repair-extra-order">
                      Other garments on this invoice
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Bringing more than one garment back? Add them here and the
                      customer gets a single invoice.
                    </p>
                    <AsyncCombobox<Order>
                      id="repair-extra-order"
                      endpoint="/orders"
                      queryKey="repair-extra-order-picker"
                      searchField={[
                        { id: 'orderNumber', type: 'number', prefix: 'ORD-' },
                      ]}
                      filters={[
                        {
                          id: 'customerMobile',
                          value: order.customerMobile,
                          variant: 'text',
                          operator: 'eq',
                        },
                        {
                          id: 'status',
                          value: 'collected',
                          variant: 'text',
                          operator: 'eq',
                        },
                      ]}
                      toOption={(o) => ({
                        value: o.id,
                        label: `ORD-${o.orderNumber} · ${o.material}`,
                      })}
                      value={null}
                      onValueChange={() => undefined}
                      onSelectRow={(row) => {
                        if (
                          row &&
                          row.id !== order.id &&
                          row.outcome === 'active' &&
                          !extras.some((e) => e.order.id === row.id)
                        )
                          setExtras((rows) => [
                            ...rows,
                            { order: row, reason: '', charge: '' },
                          ])
                      }}
                      placeholder="Search by order number..."
                      emptyMessage="No other collected orders for this customer."
                    />
                    {extras.map((extra, index) => (
                      <div
                        key={extra.order.id}
                        className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_8rem_auto]"
                      >
                        <p className="text-sm font-medium sm:col-span-3">
                          ORD-{extra.order.orderNumber} · {extra.order.material}
                        </p>
                        <Input
                          aria-label={`Reason for ORD-${extra.order.orderNumber}`}
                          value={extra.reason}
                          onChange={(e) =>
                            updateExtra(index, { reason: e.target.value })
                          }
                          placeholder="What needs putting right?"
                        />
                        <Input
                          aria-label={`Charge for ORD-${extra.order.orderNumber}`}
                          type="number"
                          min="0"
                          step="0.01"
                          value={extra.charge}
                          onChange={(e) =>
                            updateExtra(index, { charge: e.target.value })
                          }
                          placeholder="0.00"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() =>
                            setExtras((rows) =>
                              rows.filter((_, i) => i !== index),
                            )
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-1">
                  <Label htmlFor="repair-charge">Charge ({CURRENCY})</Label>
                  <Input
                    id="repair-charge"
                    type="number"
                    min="0"
                    step="0.01"
                    value={charge}
                    onChange={(e) => setCharge(e.target.value)}
                    placeholder="0.00"
                  />
                  <p className="text-xs text-muted-foreground">
                    VAT included. The customer is sent a repair invoice for this
                    amount; leave at zero for free rework and they still get
                    one.
                  </p>
                </div>

                <RepairPaymentFields
                  idPrefix="repair-paid"
                  label="Paid Now"
                  amount={paid}
                  onAmountChange={setPaid}
                  paymentType={paymentType}
                  onPaymentTypeChange={setPaymentType}
                />
                {paidNow.parsed > chargeNow && (
                  <p role="alert" className="text-xs text-destructive">
                    The customer cannot pay more than the charge.
                  </p>
                )}

                <div className="space-y-1">
                  <Label htmlFor="repair-notes">Notes</Label>
                  <Textarea
                    id="repair-notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Optional"
                  />
                </div>

                <div className="space-y-3 rounded-xl border p-4">
                  <Label>Update measurements for this repair?</Label>
                  <SegmentedOptions
                    ariaLabel="Update measurements for this repair?"
                    options={['No changes', 'Update measurements']}
                    value={
                      updateMeasurement ? 'Update measurements' : 'No changes'
                    }
                    onChange={(value) =>
                      setUpdateMeasurement(value === 'Update measurements')
                    }
                    columns={2}
                  />
                  {updateMeasurement && (
                    <>
                      <p className="text-sm text-muted-foreground">
                        Start from this garment’s measurements and change what
                        needs correcting. These measurements will be saved for
                        future orders.
                      </p>
                      <MeasurementFields
                        form={form}
                        basePath="measurement"
                        history={[order.measurement]}
                      />
                      {measurementError && (
                        <p role="alert" className="text-sm text-destructive">
                          {measurementError}
                        </p>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </fieldset>
          <DialogFooter className="shrink-0">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={createRepair.isPending}
            >
              Cancel
            </Button>
            <Button
              onClick={handleConfirm}
              disabled={
                !order ||
                !reason.trim() ||
                createRepair.isPending ||
                !paymentValid
              }
            >
              {actionLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
