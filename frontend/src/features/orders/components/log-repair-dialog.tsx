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
import { Label } from '@/components/ui/label'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { ORDER_RECEIVING_FILTERS } from '@/features/locations/lib/location-filters'
import type { Location } from '@/features/locations/types/location'
import { useCustomer } from '@/features/customers/hooks/use-customer'
import { ApiError } from '@/lib/api'
import { useCreateRepair } from '../hooks/use-create-repair'
import { RepairCustomerPicker } from './repair-customer-picker'
import type { RepairCustomer } from './repair-customer-picker'
import { soldProductOption, soldTo } from '../lib/sold-products'
import {
  EMPTY_GARMENT,
  ExtraOrderCard,
  RepairGarmentCard,
} from './repair-garment-card'
import type { GarmentDraft } from './repair-garment-card'
import { parsePaidAmount, RepairPaymentFields } from './repair-payment-fields'
import type {
  Order,
  OrderDetail,
  PaymentType,
  SoldProduct,
} from '../types/orders'

interface LogRepairDialogProps {
  /** The tailored garment coming in, or `product`; the first garment logged. */
  order?: OrderDetail | null
  /** The premade item coming in, as its line on the sale. */
  product?: SoldProduct | null
  onOpenChange: (open: boolean) => void
  open?: boolean
  /** Shown until a garment is chosen. */
  garmentPicker?: React.ReactNode
  /** When set, the first garment can be removed to pick a different one. */
  onClearGarment?: () => void
  actionLabel?: string
}

/** One garment of the visit: a tailored order or one piece of a sold product. */
interface VisitGarment {
  key: string
  orderId?: string
  productItemId?: string
  title: string
}

const orderGarment = (
  order: Pick<Order, 'id' | 'orderNumber' | 'material'>,
): VisitGarment => ({
  key: order.id,
  orderId: order.id,
  title: `ORD-${order.orderNumber} · ${order.material}`,
})

const productGarment = (
  product: SoldProduct,
  key: string = product.id,
): VisitGarment => ({
  key,
  productItemId: product.id,
  title: `${product.productName} · INV-${product.invoiceNumber}`,
})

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
  order = null,
  product = null,
  onOpenChange,
  open = order !== null || product !== null,
  garmentPicker,
  onClearGarment,
  actionLabel = 'Log Repair',
}: LogRepairDialogProps) {
  const createRepair = useCreateRepair()
  const first = order
    ? orderGarment(order)
    : product
      ? productGarment(product)
      : null
  // A tailored garment always has a customer. A premade sale may name nobody
  // (a walk-in) or several people, and then staff choose.
  const [pickedCustomer, setPickedCustomer] = useState<RepairCustomer | null>(
    null,
  )
  const customer: RepairCustomer | null = order
    ? {
        id: order.customerId,
        name: order.customerName,
        mobileNo: order.customerMobile,
      }
    : product?.customers.length === 1
      ? {
          id: product.customers[0].customerId,
          name: product.customers[0].name,
          mobileNo: product.customers[0].mobileNo,
        }
      : pickedCustomer
  // A premade item was never cut to a snapshot, so its measurements start from
  // the customer's latest visit.
  const customerQuery = useCustomer(product ? (customer?.id ?? null) : null)
  const customerDetail = product ? customerQuery.data : undefined
  const measurementHistory = order
    ? [order.measurement]
    : (customerDetail?.measurements ?? [])
  const startingMeasurement = measurementHistory.at(0) ?? null
  const measurementsReady = order !== null || customerDetail !== undefined
  const [previewInvoiceId, setPreviewInvoiceId] = useState<string | null>(null)
  const [paid, setPaid] = useState('')
  const [paymentType, setPaymentType] = useState<PaymentType | ''>('')
  // Where the repair is handled — the garment may come back to a different
  // branch from the one that sold it. Starts at the staff member's own branch,
  // else the branch the order was collected from.
  const defaultBranch = useApplicableDefaultLocation('receiving')
  const originalBranchId = product
    ? product.branchId
    : order?.collectionMethod === 'delivery'
      ? null
      : (order?.receivingLocationId ?? null)
  const originBranchId = product ? product.branchId : order?.receivingLocationId
  const originBranchName = product
    ? product.branchName
    : order?.receivingLocation
  const initialBranchId = defaultBranch?.id ?? originalBranchId
  const [branchId, setBranchId] = useState<string | null>(initialBranchId)
  // The garment being logged first, then any others brought back with it. All
  // are edited through the same card.
  const [others, setOthers] = useState<VisitGarment[]>([])
  const extraPieces = React.useRef(0)
  const [updateMeasurement, setUpdateMeasurement] = useState(false)
  const [measurementError, setMeasurementError] = useState('')
  const form = useForm({
    defaultValues: {
      measurement: measurementFromSnapshot(startingMeasurement),
    },
  })
  const resetMeasurement = form.reset
  const [drafts, setDrafts] = useState<Record<string, GarmentDraft>>({})

  React.useEffect(() => {
    setPaid('')
    setPaymentType('')
    setBranchId(initialBranchId)
    setPickedCustomer(null)
    setOthers([])
    setDrafts({})
    setUpdateMeasurement(false)
    setMeasurementError('')
    resetMeasurement({
      measurement: measurementFromSnapshot(startingMeasurement),
    })
    // Only a new garment restarts the booking; a late-loading default branch
    // must not overwrite a branch staff already picked.
  }, [first?.key, resetMeasurement])

  // The customer's measurements load after a premade item is chosen.
  const loadedCustomerId = customerDetail?.id
  React.useEffect(() => {
    if (!loadedCustomerId) return
    setMeasurementError('')
    resetMeasurement({
      measurement: measurementFromSnapshot(startingMeasurement),
    })
    // Not on a background refetch, which would wipe what staff are typing.
  }, [first?.key, loadedCustomerId, resetMeasurement])

  // The staff default may arrive after the dialog opens.
  React.useEffect(() => {
    if (defaultBranch) setBranchId((current) => current ?? defaultBranch.id)
  }, [defaultBranch])

  const [measurementQuestion, noMeasurement, withMeasurement] = product
    ? ['Measurements for this repair?', 'None needed', 'Add measurements']
    : [
        'Update measurements for this repair?',
        'No changes',
        'Update measurements',
      ]

  const draftOf = (id: string) => drafts[id] ?? EMPTY_GARMENT
  const patchDraft = (id: string, patch: Partial<GarmentDraft>) =>
    setDrafts((all) => ({
      ...all,
      [id]: { ...(all[id] ?? EMPTY_GARMENT), ...patch },
    }))
  const garments = first ? [first, ...others] : []
  const piecesOf = (itemId: string) =>
    garments.filter((garment) => garment.productItemId === itemId).length
  const chargeOf = (id: string) => {
    const charge = draftOf(id).charge
    return charge === '' ? 0 : Number(charge)
  }

  const paidNow = parsePaidAmount(paid)
  // Whole fils, so 0.10 + 0.70 is exactly 0.80 and not 0.7999….
  const toCents = (amount: number) => Math.round(amount * 100)
  const chargeNow =
    garments.reduce((sum, garment) => sum + toCents(chargeOf(garment.key)), 0) /
    100
  const reasonsFilled = garments.every((garment) =>
    draftOf(garment.key).reason.trim(),
  )
  const paymentValid =
    paidNow.valid &&
    (!paidNow.needsMethod || paymentType !== '') &&
    toCents(paidNow.parsed) <= toCents(chargeNow)
  const canConfirm =
    first !== null &&
    customer !== null &&
    reasonsFilled &&
    branchId !== null &&
    !createRepair.isPending &&
    paymentValid &&
    (!updateMeasurement || measurementsReady)

  const handleConfirm = async () => {
    if (!canConfirm) return

    // One measurement update covers the customer, whichever garments came in.
    const measurement = form.state.values.measurement
    if (
      updateMeasurement &&
      (!MEASUREMENT_TYPES.includes(
        measurement.type as (typeof MEASUREMENT_TYPES)[number],
      ) ||
        !measurement.fit.trim())
    ) {
      const problem = 'Choose a measurement type and enter a fit before saving.'
      setMeasurementError(problem)
      // The fields can be scrolled out of sight of the button.
      toast.error(problem)
      return
    }
    setMeasurementError('')

    const pending = createRepair.mutateAsync({
      items: garments.map(({ key, orderId, productItemId }, index) => {
        const draft = draftOf(key)
        return {
          ...(orderId ? { orderId } : { productItemId }),
          reason: draft.reason.trim(),
          charge: chargeOf(key),
          notes: draft.notes.trim() || undefined,
          // Each slip prints its own repair's measurements, so every premade
          // piece carries them; the server saves the visit once. Another
          // tailored garment keeps the measurements it was cut to.
          measurement:
            updateMeasurement && (index === 0 || productItemId)
              ? measurement
              : undefined,
        }
      }),
      amountPaid: paidNow.parsed,
      paymentType: paidNow.needsMethod
        ? (paymentType as PaymentType)
        : undefined,
      branchId,
      ...(product ? { customerId: customer.id } : {}),
    })
    toast.promise(pending, {
      loading: 'Logging repair...',
      success: 'Repair logged.',
      // Refusals say what is wrong: no pieces left, not collected yet.
      error: (error) =>
        error instanceof ApiError &&
        (error.status === 400 || error.status === 409)
          ? error.message
          : 'Could not log this repair. Please try again.',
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
                : product
                  ? `INV-${product.invoiceNumber} · ${customer?.name ?? 'Choose the customer'} — ${product.productName}`
                  : 'Select the garment that needs repair.'}
            </DialogDescription>
          </DialogHeader>

          {/* A div scrolls; a fieldset ignores overflow limits inside a flex column. */}
          <div className="min-h-0 flex-1 overflow-y-auto px-1">
            <fieldset
              disabled={createRepair.isPending}
              className="min-w-0 space-y-4"
            >
              {!first && garmentPicker}
              {first && (
                <>
                  <p className="text-sm text-muted-foreground">
                    Each garment is tracked by its own record and status. They
                    share one invoice for the customer.
                  </p>

                  {product && product.customers.length !== 1 && (
                    <RepairCustomerPicker
                      choices={product.customers}
                      value={customer}
                      onChange={setPickedCustomer}
                      // The other garments belong to the chosen customer.
                      disabled={others.length > 0}
                    />
                  )}

                  <RepairGarmentCard
                    garmentId={first.key}
                    title={first.title}
                    draft={draftOf(first.key)}
                    onChange={(patch) => patchDraft(first.key, patch)}
                    onRemove={
                      onClearGarment &&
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
                          onClearGarment()
                      })
                    }
                    removeLabel="Change garment"
                    disabled={createRepair.isPending}
                  />
                  {others.map((other) => {
                    const card = {
                      title: other.title,
                      draft: draftOf(other.key),
                      onChange: (patch: Partial<GarmentDraft>) =>
                        patchDraft(other.key, patch),
                      onRemove: () =>
                        setOthers((rows) =>
                          rows.filter((row) => row.key !== other.key),
                        ),
                    }
                    return other.orderId ? (
                      <ExtraOrderCard
                        key={other.key}
                        orderId={other.orderId}
                        {...card}
                      />
                    ) : (
                      <RepairGarmentCard
                        key={other.key}
                        garmentId={other.key}
                        {...card}
                      />
                    )
                  })}

                  {customer?.mobileNo && (
                    <div className="space-y-2">
                      <Label htmlFor="repair-extra-order">
                        Add a tailored garment
                      </Label>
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
                            value: customer.name,
                            variant: 'text',
                            operator: 'eq',
                          },
                          {
                            id: 'customerMobile',
                            value: customer.mobileNo,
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
                            row.customerName === customer.name &&
                            row.customerMobile === customer.mobileNo &&
                            row.outcome === 'active' &&
                            !garments.some((g) => g.orderId === row.id)
                          )
                            setOthers((rows) => [...rows, orderGarment(row)])
                        }}
                        placeholder="Search this customer's orders..."
                        emptyMessage="No other collected orders for this customer."
                      />
                      <Label htmlFor="repair-extra-product">
                        Add a premade item
                      </Label>
                      <AsyncCombobox<SoldProduct>
                        id="repair-extra-product"
                        endpoint="/repairs/products"
                        queryKey="repair-extra-product"
                        searchField="productName"
                        filters={
                          // A walk-in sale names nobody, so stay on that sale.
                          product?.customers.length === 0
                            ? [
                                {
                                  id: 'invoiceNumber',
                                  value: String(product.invoiceNumber),
                                  variant: 'number',
                                  operator: 'eq',
                                },
                              ]
                            : [
                                {
                                  id: 'customerName',
                                  value: customer.name,
                                  variant: 'text',
                                  operator: 'iLike',
                                },
                                {
                                  id: 'customerMobile',
                                  value: customer.mobileNo,
                                  variant: 'text',
                                  operator: 'iLike',
                                },
                              ]
                        }
                        toOption={(row) =>
                          soldProductOption(row, piecesOf(row.id), customer.id)
                        }
                        value={null}
                        onValueChange={() => undefined}
                        onSelectRow={(row) => {
                          // The search matches part of a name, so it can find
                          // someone else's sale.
                          if (
                            !row ||
                            !soldTo(row, customer.id) ||
                            piecesOf(row.id) >= row.available
                          )
                            return
                          extraPieces.current += 1
                          const piece = productGarment(
                            row,
                            `${row.id}-${extraPieces.current}`,
                          )
                          setOthers((rows) => [...rows, piece])
                        }}
                        placeholder="Search premade items they bought..."
                        emptyMessage="No premade items for this customer."
                      />
                      <p className="text-xs text-muted-foreground">
                        Same customer, one invoice.
                      </p>
                    </div>
                  )}

                  <div className="space-y-3 rounded-xl border p-4">
                    <Label>{measurementQuestion}</Label>
                    <SegmentedOptions
                      ariaLabel={measurementQuestion}
                      options={[noMeasurement, withMeasurement]}
                      value={
                        updateMeasurement ? withMeasurement : noMeasurement
                      }
                      onChange={(value) =>
                        setUpdateMeasurement(value === withMeasurement)
                      }
                      columns={2}
                    />
                    {updateMeasurement && !measurementsReady && (
                      <p
                        role={customerQuery.isError ? 'alert' : 'status'}
                        className="text-sm text-muted-foreground"
                      >
                        {!customer
                          ? 'Choose the customer first.'
                          : customerQuery.isError
                            ? "Could not load the customer's measurements. Close this and try again."
                            : 'Loading measurements...'}
                      </p>
                    )}
                    {updateMeasurement && measurementsReady && customer && (
                      <>
                        <p className="text-sm text-muted-foreground">
                          {order
                            ? `Start from ORD-${order.orderNumber}’s measurements and change what needs correcting.`
                            : 'Printed on the workshop slip of each premade item.'}{' '}
                          They are saved once for {customer.name}, for future
                          orders.
                        </p>
                        <MeasurementFields
                          form={form}
                          basePath="measurement"
                          history={measurementHistory}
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
                          : id === originBranchId
                            ? (originBranchName ?? null)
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
                      {originBranchName && branchId !== originBranchId
                        ? product
                          ? ` — the item was sold at ${originBranchName}.`
                          : ` — the order was collected from ${originBranchName}.`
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
            <Button onClick={handleConfirm} disabled={!canConfirm}>
              {actionLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
