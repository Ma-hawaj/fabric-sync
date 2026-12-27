import { CustomerLink } from '@/features/customers/components/customer-link'
import { PermissionGuard } from '@/components/permission-guard'
import { ReadinessControls } from '@/features/notifications/readiness-controls'
import * as React from 'react'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { CURRENCY } from '@/lib/currency'
import { OrderResolutionActions } from '@/features/returns/components/order-resolution-actions'
import { StaffName } from '@/features/users/components/staff-name'
import { ReadOnlyMeasurement } from '@/features/customers/components/read-only-measurement'
import {
  ArrowLeftIcon,
  FileDownIcon,
  PackageCheckIcon,
  Ruler,
  Shirt,
  Truck,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  designOptionImageSrc,
  findCategoryOptionIncludingRetired,
  useDesignOptions,
} from '@/features/design-options/hooks/use-design-options'
import { designCategoryLabel } from '@/features/design-options/lib/design-option-categories'
import { OrderTrackingPanel } from './components/order-tracking-panel'
import { LogRepairDialog } from './components/log-repair-dialog'
import { CollectOrderDialog } from './components/collect-order-dialog'
import { UndoCollectionButton } from './components/undo-collection-button'
import { useOrder } from './hooks/use-order'
import { printOrderDocument } from './lib/print-order'
import { currentStageLabel } from './lib/order-tracking'
import type { OrderDetail } from './types/orders'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

export function OrderDetailPage({ orderId }: { orderId: string }) {
  const { data: order, isLoading, isError } = useOrder(orderId)
  const [repairOrderId, setRepairOrderId] = useState<string | null>(null)
  const [collectOpen, setCollectOpen] = useState(false)
  const closed = order?.outcome === 'cancelled' || order?.outcome === 'returned'

  if (isLoading) {
    return (
      <div className="text-center text-sm text-muted-foreground">
        Loading order...
      </div>
    )
  }

  if (isError || !order) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center text-sm text-destructive">
        Could not load this order.
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/orders"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="h-4 w-4" />
          Orders
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-info/10 text-info">
              <PackageCheckIcon className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold leading-tight tracking-tight">
                Order ORD-{order.orderNumber}
              </h1>
              <p className="text-muted-foreground">
                <CustomerLink customerId={order.customerId}>
                  {order.customerName}
                </CustomerLink>
                {' · '}
                {new Date(order.invoiceDate).toLocaleDateString()}
                {' · '}
                <span className="font-mono">INV-{order.invoiceNumber}</span>
              </p>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-2">
            {order.isUrgent && <StatusBadge tone="danger">Urgent</StatusBadge>}
            <StatusBadge
              tone={
                closed
                  ? 'neutral'
                  : order.status === 'collected' || order.status === 'ready'
                    ? 'success'
                    : 'info'
              }
            >
              {closed
                ? order.outcome === 'cancelled'
                  ? 'Cancelled'
                  : 'Returned'
                : order.status === 'collected'
                  ? 'Collected'
                  : order.status === 'ready'
                    ? `Ready for ${order.collectionMethod === 'delivery' ? 'delivery' : 'pickup'}`
                    : 'Pending'}
            </StatusBadge>
            <StatusBadge
              tone={
                order.invoicePaymentStatus === 'paid'
                  ? 'success'
                  : order.invoicePaymentStatus === 'partial'
                    ? 'warning'
                    : 'danger'
              }
              className="capitalize"
            >
              {order.invoicePaymentStatus === 'partial'
                ? 'Partially paid'
                : order.invoicePaymentStatus === 'paid'
                  ? 'Paid'
                  : 'Unpaid'}
            </StatusBadge>
          </div>
        </div>

        {!order.productionLocationInferred && (
          <p className="text-xs text-muted-foreground">
            Made at {order.productionLocation ?? 'no location assigned yet'}
          </p>
        )}

        <div className="flex items-center gap-2">
          <ExportPdfButton order={order} />
          {!closed && (
            <ReadinessControls
              id={order.id}
              invoiceId={order.invoiceId}
              scope="orders"
              collectionMethod={order.collectionMethod}
              status={order.status}
              readyAt={order.readyAt}
              readyBy={order.readyBy}
            />
          )}
          <PermissionGuard method="POST" path="/orders/:id/cancel">
            <OrderResolutionActions order={order} />
          </PermissionGuard>
          <PermissionGuard method="POST" path="/orders/:id/collect">
            <Button
              variant="outline"
              className="text-info hover:text-info/80 hover:bg-info/5 dark:hover:bg-info/10"
              disabled={closed || order.status === 'collected'}
              onClick={() => setCollectOpen(true)}
            >
              {order.status === 'collected' ? 'Collected' : 'Mark Collected'}
            </Button>
          </PermissionGuard>
          <UndoCollectionButton order={order} />
        </div>
      </div>

      {closed && (
        <section className="space-y-2 rounded-xl border bg-card p-4 text-sm">
          <h2 className="font-semibold">
            {order.outcome === 'cancelled'
              ? 'Order cancelled'
              : 'Order returned'}
          </h2>
          <p>{order.closureReason}</p>
          <p>
            Credit: {currencyFormatter.format(order.creditAmount ?? 0)}
            {order.retainedCharge > 0
              ? ` · Retained charge: ${currencyFormatter.format(order.retainedCharge)}`
              : ''}
            {order.restoredMaterialQuantity > 0
              ? ` · Unused fabric restored: ${order.restoredMaterialQuantity} m`
              : ''}
          </p>
          <p className="text-xs text-muted-foreground">
            {order.closedAt ? new Date(order.closedAt).toLocaleString() : ''}
            {order.closedBy && (
              <>
                {' '}
                · Recorded by <StaffName userId={order.closedBy} />
              </>
            )}
          </p>
          <PermissionGuard
            method="GET"
            path="/invoices/:id"
            fallback={<span>View invoice credit and refund history</span>}
          >
            <Link
              to="/invoices/$invoiceId"
              params={{ invoiceId: order.invoiceId }}
              className="text-info hover:underline"
            >
              View invoice credit and refund history
            </Link>
          </PermissionGuard>
        </section>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <DetailCard icon={<Users className="h-3.5 w-3.5" />} title="Customer">
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Customer ID</dt>
              <dd>
                <CustomerLink
                  customerId={order.customerId}
                  className="font-mono"
                >
                  C-{order.customerNumber}
                </CustomerLink>
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Name</dt>
              <dd>
                <CustomerLink
                  customerId={order.customerId}
                  className="font-medium"
                >
                  {order.customerName}
                </CustomerLink>
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Mobile</dt>
              <dd className="font-medium" dir="ltr">
                {order.customerMobile}
              </dd>
            </div>
          </dl>
        </DetailCard>

        <DetailCard icon={<Truck className="h-3.5 w-3.5" />} title="Order">
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Material</dt>
              <dd className="font-medium">
                {order.material}
                {order.materialSource === 'customer' && (
                  <span className="block text-xs text-muted-foreground">
                    Customer material
                  </span>
                )}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Quantity</dt>
              <dd className="font-medium">{order.materialAmount} m</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Price</dt>
              <dd className="font-medium">
                {currencyFormatter.format(order.price)}
                {order.urgentCharge > 0 && (
                  <div className="text-xs text-muted-foreground">
                    Urgent charge:{' '}
                    {currencyFormatter.format(order.urgentCharge)}
                  </div>
                )}
              </dd>
            </div>
            {order.materialSource === 'shop' && (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Material from</dt>
                <dd className="font-medium">
                  {order.materialLocation ?? 'Not assigned'}
                </dd>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Made at</dt>
              <dd className="font-medium">
                {order.productionLocation ?? 'Not assigned'}
                {order.productionLocationInferred && ' (inferred)'}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">
                {order.collectionMethod === 'delivery'
                  ? 'Customer address'
                  : order.status === 'collected'
                    ? 'Collected from'
                    : 'Collection location'}
              </dt>
              <dd className="font-medium">
                {(order.collectionMethod === 'delivery'
                  ? order.customerAddress
                  : order.receivingLocation) ?? 'Not assigned'}
              </dd>
            </div>
            {(closed || order.currentStage) && (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Current stage</dt>
                <dd className="font-medium">
                  {closed ? currentStageLabel(order) : order.currentStage}
                </dd>
              </div>
            )}
          </dl>
        </DetailCard>
      </div>

      <section className="space-y-3">
        <SectionHeading icon={<Shirt className="h-3.5 w-3.5" />}>
          Design
        </SectionHeading>
        <DesignDetails order={order} />
      </section>

      <section className="space-y-3">
        <SectionHeading icon={<Ruler className="h-3.5 w-3.5" />}>
          Measurements
        </SectionHeading>
        <p className="font-mono text-sm text-muted-foreground">
          {order.measurement.readableId}
        </p>
        <ReadOnlyMeasurement measurement={order.measurement} />
      </section>

      <section className="rounded-xl border border-border/60 bg-card p-5 shadow-sm">
        <OrderTrackingPanel
          order={order}
          onLogRepair={(o) => setRepairOrderId(o.id)}
        />
      </section>

      <section className="rounded-xl border border-border/60 bg-card p-4 shadow-sm">
        <dl className="ms-auto max-w-sm space-y-1.5 text-sm">
          <PaymentRow
            label={closed ? 'Original Invoice Total' : 'Invoice Total'}
            value={order.invoiceTotalPrice}
          />
          {order.invoiceGiftCardRedeemed > 0 && (
            <PaymentRow
              label={
                closed ? 'Original gift card payment' : 'Paid by gift card'
              }
              value={-order.invoiceGiftCardRedeemed}
            />
          )}
          <PaymentRow
            label={closed ? 'Original payments' : 'Paid'}
            value={-order.invoiceAmountPaid}
          />
          <PaymentRow
            label="Balance due"
            value={order.invoiceBalanceDue}
            emphasis
          />
        </dl>
      </section>

      <CollectOrderDialog
        order={collectOpen ? order : null}
        onOpenChange={(open) => !open && setCollectOpen(false)}
      />

      <LogRepairDialog
        order={repairOrderId === order.id ? order : null}
        onOpenChange={(open) => !open && setRepairOrderId(null)}
      />
    </div>
  )
}

// The made-to-measure choices, in the same fixed slot order the invoice
// document prints them in. A stored value that matches a catalog slug shows
// its illustration when one was uploaded; a legacy free-text value (e.g.
// "Saudi") shows as text only.
const DESIGN_SLOTS: {
  category: string
  value: (order: OrderDetail) => string | null
}[] = [
  { category: 'thob_type', value: (order) => order.thobeType },
  { category: 'neck', value: (order) => order.collar },
  { category: 'sleeve', value: (order) => order.sleeve },
  { category: 'front_pocket', value: (order) => order.fPocket },
  { category: 'side_pocket', value: (order) => order.sPocket },
  { category: 'patti', value: (order) => order.patti },
  { category: 'emd', value: (order) => order.emd },
]

function DesignDetails({ order }: { order: OrderDetail }) {
  const { data: options = [] } = useDesignOptions()
  const slots = DESIGN_SLOTS.map((slot) => {
    const raw = slot.value(order)?.trim() ?? ''
    if (!raw) return null
    const match =
      findCategoryOptionIncludingRetired(options, slot.category, raw) ?? null
    return {
      label: designCategoryLabel(slot.category),
      raw,
      match,
      image: match ? designOptionImageSrc(match) : null,
    }
  }).filter((slot): slot is NonNullable<typeof slot> => slot !== null)
  const note = order.moreDetails?.trim() || null

  if (slots.length === 0 && !note) {
    return (
      <p className="rounded-xl border border-border/60 bg-card p-4 text-sm text-muted-foreground shadow-sm">
        No design choices recorded.
      </p>
    )
  }

  return (
    <div className="rounded-xl border border-border/60 bg-card p-4 shadow-sm">
      {slots.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {slots.map((slot) => (
            <div
              key={slot.label}
              className="flex flex-col items-center gap-1.5 rounded-lg border border-border/60 bg-background p-2 text-center"
            >
              {slot.image ? (
                <img
                  src={slot.image}
                  alt={slot.match?.label ?? slot.raw}
                  draggable={false}
                  className="h-20 w-full object-contain"
                />
              ) : null}
              <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {slot.label}
              </div>
              <div className="text-sm font-semibold leading-tight">
                {slot.match ? slot.match.label : slot.raw}
              </div>
            </div>
          ))}
        </div>
      )}
      {note && (
        <p className="mt-3 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Note: </span>
          {note}
        </p>
      )}
    </div>
  )
}

function ExportPdfButton({ order }: { order: OrderDetail }) {
  const [isPrinting, setIsPrinting] = useState(false)

  return (
    <Button
      variant="outline"
      disabled={isPrinting}
      onClick={() => {
        setIsPrinting(true)
        const pending = printOrderDocument(order.id).finally(() =>
          setIsPrinting(false),
        )
        toast.promise(pending, {
          loading: 'Preparing the order...',
          success: 'Order ready — choose "Save as PDF" to download it.',
          error: 'Could not prepare this order document. Please try again.',
        })
      }}
    >
      <FileDownIcon className="h-4 w-4" />
      Export PDF
    </Button>
  )
}

function DetailCard({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode
  title: string
  children: React.ReactNode
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-card p-4 shadow-sm">
      <h3 className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {icon}
        {title}
      </h3>
      {children}
    </div>
  )
}

function SectionHeading({
  icon,
  children,
}: {
  icon: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
      {icon}
      {children}
    </h2>
  )
}

function PaymentRow({
  label,
  value,
  emphasis,
}: {
  label: string
  value: number
  emphasis?: boolean
}) {
  return (
    <div className="flex justify-between gap-6">
      <dt className={emphasis ? 'font-semibold' : 'text-muted-foreground'}>
        {label}
      </dt>
      <dd
        className={
          emphasis
            ? 'font-bold tabular-nums'
            : 'font-medium tabular-nums text-foreground'
        }
      >
        {currencyFormatter.format(value)}
      </dd>
    </div>
  )
}
