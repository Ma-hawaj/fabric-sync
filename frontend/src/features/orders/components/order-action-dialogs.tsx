import { useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import {
  MarkReadyDialog,
  ReopenProductionDialog,
} from '@/features/notifications/readiness-controls'
import { OrderResolutionDialog } from '@/features/returns/components/order-resolution-actions'
import { useOrder } from '../hooks/use-order'
import { CollectOrderDialog } from './collect-order-dialog'
import { LogRepairDialog } from './log-repair-dialog'
import { OrderManageDialog } from './order-manage-dialog'
import { UndoCollectionDialog } from './undo-collection-button'
import type { Order } from '../types/orders'

/** What an order row's menu can open. */
export type OrderAction =
  | 'manage'
  | 'ready'
  | 'reopen'
  | 'notify'
  | 'collect'
  | 'undo-collection'
  | 'repair'
  /** Return a collected order, or cancel one still in the shop. */
  | 'resolve'

type OpenAction = { action: OrderAction; order: Order } | null

/** The dialog an order row asked for, held by the page that shows the rows. */
export function useOrderActions() {
  const [open, setOpen] = useState<OpenAction>(null)
  const onAction = useCallback(
    (action: OrderAction, order: Order) => setOpen({ action, order }),
    [],
  )
  const onClose = useCallback(() => setOpen(null), [])
  return { onAction, open, onClose }
}

export function OrderActionDialogs({
  open,
  onClose,
}: {
  open: OpenAction
  onClose: () => void
}) {
  const orderFor = (action: OrderAction) =>
    open?.action === action ? open.order : null
  const manage = orderFor('manage')
  const ready = orderFor('ready')
  const reopen = orderFor('reopen')
  const notify = orderFor('notify')
  const collect = orderFor('collect')
  const undo = orderFor('undo-collection')
  const repair = orderFor('repair')
  const resolve = orderFor('resolve')
  const onOpenChange = (isOpen: boolean) => !isOpen && onClose()

  return (
    <>
      <OrderManageDialog
        orderId={manage?.id ?? null}
        onOpenChange={onOpenChange}
      />
      {/* Always mounted: its follow-up pickup notice outlives the question. */}
      <MarkReadyDialog
        target={
          ready && {
            id: ready.id,
            invoiceId: ready.invoiceId,
            scope: 'orders',
            collectionMethod: ready.collectionMethod,
          }
        }
        onClose={onClose}
      />
      <ReopenProductionDialog orderId={reopen?.id ?? null} onClose={onClose} />
      <NotificationDialog
        invoiceId={notify?.invoiceId ?? null}
        kind="invoice_ready"
        onClose={onClose}
      />
      {collect && (
        <CollectOrderDialog order={collect} onOpenChange={onOpenChange} />
      )}
      <UndoCollectionDialog order={undo} onClose={onClose} />
      {repair && (
        <LogRowRepair
          key={repair.id}
          orderId={repair.id}
          onOpenChange={onOpenChange}
        />
      )}
      <OrderResolutionDialog order={resolve} onClose={onClose} />
    </>
  )
}

/** A repair needs the garment's measurements, which a table row doesn't carry. */
function LogRowRepair({
  orderId,
  onOpenChange,
}: {
  orderId: string
  onOpenChange: (open: boolean) => void
}) {
  const { data: order, isError, refetch } = useOrder(orderId)
  return (
    <LogRepairDialog
      open
      order={order ?? null}
      onOpenChange={onOpenChange}
      garmentPicker={
        isError ? (
          <div role="alert" className="space-y-3 text-sm">
            <p>Could not load this order.</p>
            <Button variant="outline" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm">
            Loading order...
          </p>
        )
      }
    />
  )
}
