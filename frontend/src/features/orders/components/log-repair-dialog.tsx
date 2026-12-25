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
import { branchDayMessage } from '@/features/branch-closing/lib/branch-day'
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
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { ORDER_RECEIVING_FILTERS } from '@/features/locations/lib/location-filters'
import type { Location } from '@/features/locations/types/location'
import { useCreateRepair } from '../hooks/use-create-repair'
import {
  EMPTY_GARMENT,
  ExtraGarmentCard,
  RepairGarmentCard,
} from './repair-garment-card'
import type { GarmentDraft } from './repair-garment-card'
import { parsePaidAmount, RepairPaymentFields } from './repair-payment-fields'
import type { Order, OrderDetail, PaymentType } from '../types/orders'

interface LogRepairDialogProps {
  order: OrderDetail | null
  onOpenChange: (open: boolean) => void
  open?: boolean
  orderPicker?: React.ReactNode
  /** When set, the first garment can be removed to pick a different order. */
  onClearOrder?: () => void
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
  onClearOrder,
  actionLabel = 'Log Repair',
}: LogRepairDialogProps) {
  const createRepair = useCreateRepair()
  const [previewInvoiceId, setPreviewInvoiceId] = useState<string | null>(null)
  const [paid, setPaid] = useState('')
  const [paymentType, setPaymentType] = useState<PaymentType | ''>('')
  // Where the repair is handled — the garment may come back to a different
  // branch from the one that sold it. Starts at the staff member's own branch,
  // else the branch the order was collected from.
  const defaultBranch = useApplicableDefaultLocation('receiving')
  const originalBranchId =
    order?.collectionMethod === 'delivery'
      ? null
      : (order?.receivingLocationId ?? null)
  const initialBranchId = defaultBranch?.id ?? originalBranchId
  const [branchId, setBranchId] = useState<string | null>(initialBranchId)
  // The garment being logged first, then any others brought back with it. All
  // are edited through the same card.
  const [others, setOthers] = useState<Order[]>([])
  const [updateMeasurement, setUpdateMeasurement] = useState(false)
  const [measurementError, setMeasurementError] = useState('')
  const form = useForm({
    defaultValues: {
      measurement: measurementFromSnapshot(order?.measurement ?? null),
    },
  })
  const resetMeasurement = form.reset
  const [drafts, setDrafts] = useState<Record<string, GarmentDraft>>({})

  React.useEffect(() => {
    setPaid('')
    setPaymentType('')
    setBranchId(initialBranchId)
    setOthers([])
    setDrafts({})
    setUpdateMeasurement(false)
    setMeasurementError('')
    resetMeasurement({
      measurement: measurementFromSnapshot(order?.measurement ?? null),
    })
    // Only a new order restarts the booking; a late-loading default branch
    // must not overwrite a branch staff already picked.
  }, [order?.id, resetMeasurement])

  // The staff default may arrive after the dialog opens.
  React.useEffect(() => {
    if (defaultBranch) setBranchId((current) => current ?? defaultBranch.id)
  }, [defaultBranch])

  const draftOf = (id: string) => drafts[id] ?? EMPTY_GARMENT
  const patchDraft = (id: string, patch: Partial<GarmentDraft>) =>
    setDrafts((all) => ({
      ...all,
      [id]: { ...(all[id] ?? EMPTY_GARMENT), ...patch },
    }))
  const garmentIds = order ? [order.id, ...others.map((o) => o.id)] : []
  const chargeOf = (id: string) => {
    const charge = draftOf(id).charge
    return charge === '' ? 0 : Number(charge)
  }

  const paidNow = parsePaidAmount(paid)
  // Whole fils, so 0.10 + 0.70 is exactly 0.80 and not 0.7999….
  const toCents = (amount: number) => Math.round(amount * 100)
  const chargeNow =
    garmentIds.reduce((sum, id) => sum + toCents(chargeOf(id)), 0) / 100
  const reasonsFilled = garmentIds.every((id) => draftOf(id).reason.trim())
  const paymentValid =
    paidNow.valid &&
    (!paidNow.needsMethod || paymentType !== '') &&
    toCents(paidNow.parsed) <= toCents(chargeNow)

  const handleConfirm = async () => {
    if (
      !order ||
      !reasonsFilled ||
      !branchId ||
      createRepair.isPending ||
      !paymentValid
    )
      return

    // One measurement update covers the customer, whichever garments came in.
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
      items: garmentIds.map((id, index) => {
        const draft = draftOf(id)
        return {
          orderId: id,
          reason: draft.reason.trim(),
          charge: chargeOf(id),
          notes: draft.notes.trim() || undefined,
          // Saved once for the customer, with the first garment.
          measurement:
            index === 0 && updateMeasurement ? measurement : undefined,
        }
      }),
      amountPaid: paidNow.parsed,
      paymentType: paidNow.needsMethod
        ? (paymentType as PaymentType)
        : undefined,
      branchId,
    })
    toast.promise(pending, {
      loading: 'Logging repair...',
      success: 'Repair logged.',
      error: (error) =>
        branchDayMessage(error) ??
        'Could not log this repair. Please try again.',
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

          {/* A div scrolls; a fieldset ignores overflow limits inside a flex column. */}
          <div className="min-h-0 flex-1 overflow-y-auto px-1">
            <fieldset
              disabled={createRepair.isPending}
              className="min-w-0 space-y-4"
            >
              {!order && orderPicker}
              {order && (
                <>
                  <p className="text-sm text-muted-foreground">
                    Each garment is tracked by its own record and status. They
                    share one invoice for the customer.
                  </p>

                  <RepairGarmentCard
                    order={order}
                    title={`ORD-${order.orderNumber} · ${order.material}`}
                    draft={draftOf(order.id)}
                    onChange={(patch) => patchDraft(order.id, patch)}
                    onRemove={
                      onClearOrder &&
                      (() => {
                        // Changing the first garment resets the whole booking.
                        const started =
                          others.length > 0 ||
                          paid !== '' ||
                          updateMeasurement ||
                          Object.values(drafts).some(
                            (d) => d.reason || d.charge || d.notes,
                          )
                        if (
                          !started ||
                          window.confirm(
                            'Change the first garment? Everything entered so far will be cleared.',
                          )
                        )
                          onClearOrder()
                      })
                    }
                    removeLabel="Change garment"
                    disabled={createRepair.isPending}
                  />
                  {others.map((other) => (
                    <ExtraGarmentCard
                      key={other.id}
                      orderId={other.id}
                      title={`ORD-${other.orderNumber} · ${other.material}`}
                      draft={draftOf(other.id)}
                      onChange={(patch) => patchDraft(other.id, patch)}
                      onRemove={() =>
                        setOthers((rows) =>
                          rows.filter((r) => r.id !== other.id),
                        )
                      }
                    />
                  ))}

                  {order.customerMobile && (
                    <div className="space-y-2">
                      <Label htmlFor="repair-extra-order">Add a garment</Label>
                      <AsyncCombobox<Order>
                        id="repair-extra-order"
                        endpoint="/orders"
                        queryKey="repair-extra-order-picker"
                        searchField={[
                          { id: 'orderNumber', type: 'number', prefix: 'ORD-' },
                        ]}
                        filters={[
                          // (name, mobile) is what makes a customer unique, so
                          // both together pick out this customer and nobody
                          // who merely shares the number.
                          {
                            id: 'customerName',
                            value: order.customerName,
                            variant: 'text',
                            operator: 'eq',
                          },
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
                            row.customerName === order.customerName &&
                            row.customerMobile === order.customerMobile &&
                            row.outcome === 'active' &&
                            !others.some((o) => o.id === row.id)
                          )
                            setOthers((rows) => [...rows, row])
                        }}
                        placeholder="Search this customer's orders..."
                        emptyMessage="No other collected orders for this customer."
                      />
                      <p className="text-xs text-muted-foreground">
                        Same customer, one invoice.
                      </p>
                    </div>
                  )}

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
                          Start from ORD-{order.orderNumber}’s measurements and
                          change what needs correcting. They are saved once for{' '}
                          {order.customerName}, for future orders.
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

                  <div className="space-y-2">
                    <Label htmlFor="repair-branch">Repair branch</Label>
                    <AsyncCombobox<Location>
                      id="repair-branch"
                      endpoint="/locations"
                      queryKey="repair-branch"
                      searchField="name"
                      filters={ORDER_RECEIVING_FILTERS}
                      toOption={(location) => ({
                        value: location.id,
                        label: location.name,
                      })}
                      getValueLabel={(id) =>
                        id === defaultBranch?.id
                          ? defaultBranch.name
                          : id === order.receivingLocationId
                            ? order.receivingLocation
                            : null
                      }
                      value={branchId}
                      onValueChange={setBranchId}
                      placeholder="Search branch..."
                      emptyMessage="No active order-receiving branches found."
                    />
                    <p className="text-xs text-muted-foreground">
                      The repair invoice is issued here and the customer
                      collects here
                      {order.receivingLocation &&
                      branchId !== order.receivingLocationId
                        ? ` — the order was collected from ${order.receivingLocation}.`
                        : '.'}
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
                  {toCents(paidNow.parsed) > toCents(chargeNow) && (
                    <p role="alert" className="text-xs text-destructive">
                      The customer cannot pay more than the total charge.
                    </p>
                  )}
                </>
              )}
            </fieldset>
          </div>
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
                !reasonsFilled ||
                !branchId ||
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
