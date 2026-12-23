import { useState } from 'react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { soldProductOption } from '../lib/sold-products'
import { useOrder } from '../hooks/use-order'
import { LogRepairDialog } from './log-repair-dialog'
import type { Order, SoldProduct } from '../types/orders'

function orderOption(order: Order) {
  const closed = order.outcome !== 'active' ? ` · ${order.outcome}` : ''
  return {
    value: order.id,
    label: `ORD-${order.orderNumber} · INV-${order.invoiceNumber} · ${order.customerName} · ${order.customerMobile} · ${order.material}${closed}`,
  }
}

const TAILORED = 'Tailored order'
const PREMADE = 'Premade item'

/** Mounted only while open, so each new repair starts with a fresh selection. */
export function CreateRepairDialog({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void
}) {
  const [garmentType, setGarmentType] = useState(TAILORED)
  const [product, setProduct] = useState<SoldProduct | null>(null)
  const [orderId, setOrderId] = useState<string | null>(null)
  const { data: order, isPending, isError, refetch } = useOrder(orderId)
  const closed = order && order.outcome !== 'active'
  const uncollected = order && !closed && order.status !== 'collected'

  return (
    <LogRepairDialog
      open
      actionLabel="Create Repair"
      order={order && !closed && !uncollected ? order : null}
      onOpenChange={onOpenChange}
      product={product}
      onClearGarment={() => {
        setOrderId(null)
        setProduct(null)
      }}
      garmentPicker={
        <div className="space-y-2">
          <SegmentedOptions
            ariaLabel="What is being repaired?"
            options={[TAILORED, PREMADE]}
            value={garmentType}
            onChange={(type) => {
              setGarmentType(type)
              setOrderId(null)
            }}
          />
          <Label htmlFor="repair-garment">Garment</Label>
          {garmentType === PREMADE ? (
            <>
              <AsyncCombobox<SoldProduct>
                key="product"
                id="repair-garment"
                endpoint="/repairs/products"
                queryKey="repair-product-picker"
                searchField={[
                  { id: 'invoiceNumber', type: 'number', prefix: 'INV-' },
                  'customerName',
                  'customerMobile',
                  'productName',
                ]}
                toOption={soldProductOption}
                value={null}
                onValueChange={() => undefined}
                onSelectRow={setProduct}
                placeholder="Search by invoice number, customer, mobile or product..."
                emptyMessage="No sold products found."
              />
              <p className="text-xs text-muted-foreground">
                Items sold on an invoice. Save the sale first if they are buying
                it now.
              </p>
            </>
          ) : (
            <AsyncCombobox<Order>
              key="order"
              id="repair-garment"
              endpoint="/orders"
              queryKey="repair-order-picker"
              searchField={[
                { id: 'orderNumber', type: 'number', prefix: 'ORD-' },
                'customerName',
                'customerMobile',
              ]}
              toOption={orderOption}
              value={orderId}
              onValueChange={setOrderId}
              placeholder="Search by order number, customer name or mobile..."
              emptyMessage="No orders found."
            />
          )}
          {orderId && isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading order details...
            </p>
          )}
          {isError && (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>Could not load this order. Please try again.</p>
              <Button variant="outline" onClick={() => void refetch()}>
                Retry
              </Button>
            </div>
          )}
          {uncollected && (
            <p role="alert" className="text-sm text-destructive">
              This order has not been collected yet. A repair can only be opened
              for a garment the customer already has.
            </p>
          )}
          {closed && (
            <p role="alert" className="text-sm text-destructive">
              This order is {order.outcome}. Select an active order to create a
              repair.
            </p>
          )}
        </div>
      }
    />
  )
}
