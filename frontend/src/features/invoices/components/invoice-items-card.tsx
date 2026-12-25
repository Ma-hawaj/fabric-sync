import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'
import { CustomerLink } from '@/features/customers/components/customer-link'
import { OrderPriorityIndicator } from '@/features/orders/components/order-priority-indicator'
import { StageBadge } from '@/features/orders/components/stage-badge'
import { useOrders } from '@/features/orders/hooks/use-orders'
import { currentStageLabel } from '@/features/orders/lib/order-tracking'
import type { Order } from '@/features/orders/types/orders'
import type { ReturnContext } from '@/features/returns/types/returns'
import { cn } from '@/lib/utils'
import type { InvoiceDetail, InvoiceLine } from '../types/invoice-detail'
import {
  garmentProgress,
  groupLines,
  plainAmount,
} from '../lib/invoice-overview'

const LINE_KIND_LABELS: Record<InvoiceLine['kind'], string> = {
  order: 'Tailoring',
  product: 'Product',
  material: 'Fabric',
  gift_card: 'Gift card',
  repair: 'Repair',
}

/** Who gets what, and how far along each garment is. */
export function InvoiceItemsCard({
  detail,
  returns,
  action,
}: {
  detail: InvoiceDetail
  returns: ReturnContext['returns']
  /** Sits beside the progress, e.g. notifying the customer. */
  action?: ReactNode
}) {
  const [showDesigns, setShowDesigns] = useState(false)
  const progress = garmentProgress(detail)
  const groups = groupLines(detail)
  const { data: orders } = useOrders(
    new URLSearchParams({
      filters: JSON.stringify([
        { id: 'invoiceId', value: detail.id, variant: 'text', operator: 'eq' },
      ]),
    }),
    { enabled: detail.lines.some((line) => line.kind === 'order') },
  )
  const ordersById = new Map(orders.map((order) => [order.id, order]))
  const hasDesigns = detail.lines.some((line) => line.detail)

  return (
    <section
      aria-labelledby="invoice-items-heading"
      className="rounded-xl border bg-card px-5 pt-4 pb-2 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="invoice-items-heading" className="text-base font-semibold">
            {progress?.title ?? 'Items'}
          </h2>
          {progress ? (
            <p className="text-sm text-muted-foreground">
              {progress.description}
            </p>
          ) : (
            detail.collectionMethod === 'delivery' && (
              <p className="text-sm text-muted-foreground">Delivery</p>
            )
          )}
        </div>
        {action}
      </div>

      {progress && (
        <div aria-hidden="true" className="mt-3.5 flex gap-1">
          {Array.from({ length: progress.total }, (_, index) => (
            <span
              key={index}
              className={cn(
                'h-1.5 flex-1 rounded-full',
                index < progress.done ? 'bg-success' : 'bg-muted',
              )}
            />
          ))}
        </div>
      )}

      <div className="mt-4 space-y-5">
        {groups.map((group) => (
          <div key={group.key}>
            {group.customer ? (
              <div className="pb-2">
                <div className="flex flex-wrap items-baseline gap-x-2.5">
                  <h3 className="text-sm font-semibold">
                    <CustomerLink customerId={group.customer.customerId}>
                      {group.customer.name}
                    </CustomerLink>
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {group.customer.customerNumber != null && (
                      <>
                        <span className="font-mono">
                          C-{group.customer.customerNumber}
                        </span>
                        {' · '}
                      </>
                    )}
                    <span dir="ltr">{group.customer.mobileNo}</span>
                  </span>
                </div>
                {group.customer.address && (
                  <p className="text-xs whitespace-pre-line text-muted-foreground">
                    {group.customer.address}
                  </p>
                )}
              </div>
            ) : (
              groups.length > 1 && (
                <h3 className="pb-2 text-sm font-semibold">Other items</h3>
              )
            )}
            {/* Bleeds by the cells' own padding, so text lines up. */}
            {group.lines.length > 0 && (
              <div className="-mx-2 border-t">
                <Table
                  aria-label={
                    group.customer
                      ? `Items for ${group.customer.name}`
                      : 'Items'
                  }
                  className="table-fixed"
                >
                  <TableBody>
                    {group.lines.map((line, index) => (
                      <ItemRow
                        key={line.orderId ?? `${line.description}-${index}`}
                        line={line}
                        order={
                          line.kind === 'order' && line.orderId
                            ? ordersById.get(line.orderId)
                            : undefined
                        }
                        soldIn={detail.packages?.find(
                          (item) => item.id === line.packageId,
                        )}
                        returned={returns.find((entry) =>
                          entry.lines.some(
                            (item) =>
                              line.orderId !== null &&
                              item.lineId === line.orderId,
                          ),
                        )}
                        showDesign={showDesigns}
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        ))}
      </div>

      {hasDesigns ? (
        <Button
          type="button"
          variant="link"
          className="my-1 px-0 text-info"
          aria-expanded={showDesigns}
          onClick={() => setShowDesigns((value) => !value)}
        >
          {showDesigns ? 'Hide design details' : 'Show design details'}
        </Button>
      ) : (
        <div className="h-2" />
      )}
    </section>
  )
}

function ItemRow({
  line,
  order,
  soldIn,
  returned,
  showDesign,
}: {
  line: InvoiceLine
  order: Order | undefined
  soldIn: { name: string; price: number } | undefined
  returned: ReturnContext['returns'][number] | undefined
  showDesign: boolean
}) {
  const orderId = line.kind === 'order' ? line.orderId : null
  const quantity = `${line.quantity}${line.unit ? ` ${line.unit}` : ''}`
  return (
    <TableRow
      // The order link covers the row, so anywhere on it opens the order.
      className={cn('relative', !orderId && 'hover:bg-transparent')}
    >
      <TableCell className="w-1/2 align-top whitespace-normal">
        <div className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
          {orderId ? (
            <Link
              to="/orders/$orderId"
              params={{ orderId }}
              className="outline-none after:absolute after:inset-0 after:rounded-md hover:underline focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {line.description}
            </Link>
          ) : (
            <span>{line.description}</span>
          )}
          <OrderPriorityIndicator isUrgent={line.isUrgent} />
        </div>
        <p className="mt-0.5 text-muted-foreground">
          {order ? (
            <span className="font-mono">ORD-{order.orderNumber}</span>
          ) : (
            LINE_KIND_LABELS[line.kind]
          )}
          {line.kind !== 'gift_card' && ` · ${quantity}`}
        </p>
        {soldIn && (
          <p className="mt-0.5 text-muted-foreground">
            Part of {soldIn.name} ({plainAmount(soldIn.price)}); the amount is
            this line’s share.
          </p>
        )}
        {showDesign && line.detail && (
          <p className="mt-1 text-muted-foreground">{line.detail}</p>
        )}
      </TableCell>
      <TableCell className="w-[23%] align-top whitespace-normal">
        {returned ? (
          <StatusBadge>
            {returned.kind === 'cancellation' ? 'Cancelled' : 'Returned'}
          </StatusBadge>
        ) : (
          order && <GarmentStatus order={order} />
        )}
      </TableCell>
      <TableCell className="w-[27%] text-end align-top text-sm font-medium whitespace-normal tabular-nums">
        {plainAmount(line.lineTotal)}
        {line.urgentCharge > 0 && (
          <div className="text-xs font-normal text-muted-foreground">
            + {plainAmount(line.urgentCharge)} urgent
          </div>
        )}
      </TableCell>
    </TableRow>
  )
}

function GarmentStatus({ order }: { order: Order }) {
  if (order.outcome === 'active') {
    if (order.status === 'collected')
      return <StatusBadge>Collected</StatusBadge>
    if (order.status === 'ready')
      return <StatusBadge tone="success">Ready</StatusBadge>
  }
  return <StageBadge label={currentStageLabel(order)} />
}
