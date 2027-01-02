import { Link } from '@tanstack/react-router'
import {
  ArrowRightIcon,
  BellRingIcon,
  CheckCheckIcon,
  CheckIcon,
  EyeIcon,
  FactoryIcon,
  ListChecksIcon,
  PackageCheckIcon,
  PrinterCheckIcon,
  PrinterIcon,
  ReceiptTextIcon,
  SkipForwardIcon,
  Undo2Icon,
  WrenchIcon,
  XIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { RowActions } from '@/components/data-table/row-actions'
import { viewCustomerAction } from '@/features/customers/components/view-customer-action'
import { PRINT_TOAST, needsSheet, printOrderSheets } from '../lib/order-sheets'
import {
  lastRecordedStage,
  nextStage,
  quickDoneBlockedReason,
} from '../lib/order-tracking'
import { useDismissSheetReprints } from '../hooks/use-dismiss-sheet-reprints'
import { useRecordStage } from '../hooks/use-record-stage'
import { MoveStageItems, useStageMove } from './move-stage'
import type { OrderAction } from './order-action-dialogs'
import type { Order } from '../types/orders'

/**
 * An order row's menu, on the Orders table and in an invoice's order
 * breakdown. Actions needing a dialog go to `onAction`, answered by the page's
 * `OrderActionDialogs`, so a dialog outlives the row it came from.
 */
export function OrderTableActions({
  order,
  onAction,
}: {
  order: Order
  onAction: (action: OrderAction, order: Order) => void
}) {
  const { record, isPending } = useRecordStage()
  const move = useStageMove(order)
  const reprint = useDismissSheetReprints()
  const next = nextStage(order)
  const last = lastRecordedStage(order)
  const closed = order.outcome === 'cancelled' || order.outcome === 'returned'
  const ready = order.status === 'ready' && !closed
  const collected = order.status === 'collected' && !closed
  const busy = isPending || move.isPending
  const stagePermission = {
    method: 'POST',
    path: '/orders/:id/stages/:stageId',
  }
  return (
    <>
      <RowActions
        groups={[
          {
            label: 'View & Edit',
            items: [
              {
                permission: { method: 'GET', path: '/orders/:id' },
                label: 'Manage Order',
                icon: ListChecksIcon,
                onClick: () => onAction('manage', order),
              },
              {
                permission: { method: 'GET', path: '/orders/:id' },
                label: 'View Details',
                icon: EyeIcon,
                render: (
                  <Link to="/orders/$orderId" params={{ orderId: order.id }} />
                ),
              },
              {
                permission: { method: 'GET', path: '/invoices/:id' },
                label: 'View Invoice',
                icon: ReceiptTextIcon,
                render: (
                  <Link
                    to="/invoices/$invoiceId"
                    params={{ invoiceId: order.invoiceId }}
                  />
                ),
              },
              viewCustomerAction([
                { customerId: order.customerId, name: order.customerName },
              ]),
            ],
          },
          {
            label: 'Production',
            items: [
              {
                permission: stagePermission,
                label: next ? `Finish ${next.name}` : 'Finish Stage',
                icon: CheckIcon,
                disabled:
                  busy || !next || quickDoneBlockedReason(order, next) !== null,
                onClick: () => next && void record(order, next, 'done'),
              },
              {
                permission: stagePermission,
                label: next ? `Skip ${next.name}` : 'Skip Stage',
                icon: SkipForwardIcon,
                disabled: busy || !next,
                onClick: () => next && void record(order, next, 'skipped'),
              },
              {
                permission: stagePermission,
                label: last ? `Undo ${last.name}` : 'Undo Stage',
                icon: Undo2Icon,
                disabled: busy || !last,
                onClick: () => last && void record(order, last, 'pending'),
              },
              {
                permission: {
                  method: 'PUT',
                  path: '/orders/:id/current-stage',
                },
                label: 'Move to Stage',
                icon: ArrowRightIcon,
                disabled: busy || closed || order.stages.length === 0,
                submenu: <MoveStageItems order={order} move={move} />,
              },
            ],
          },
          {
            label: 'Collection',
            items: [
              ready
                ? {
                    permission: { method: 'POST', path: '/orders/:id/reopen' },
                    label: 'Reopen Production',
                    icon: FactoryIcon,
                    onClick: () => onAction('reopen', order),
                  }
                : {
                    permission: { method: 'POST', path: '/orders/:id/ready' },
                    label: 'Mark Ready',
                    icon: PackageCheckIcon,
                    disabled: closed || order.status !== 'pending',
                    onClick: () => onAction('ready', order),
                  },
              order.collectionMethod !== 'delivery' && {
                permission: {
                  method: 'POST',
                  path: '/invoices/:id/notifications',
                },
                label: 'Notify Ready for Pickup',
                icon: BellRingIcon,
                disabled: !ready,
                onClick: () => onAction('notify', order),
              },
              collected
                ? {
                    permission: {
                      method: 'POST',
                      path: '/orders/:id/undo-collection',
                    },
                    label: 'Undo Collection',
                    icon: Undo2Icon,
                    onClick: () => onAction('undo-collection', order),
                  }
                : {
                    permission: { method: 'POST', path: '/orders/:id/collect' },
                    label: 'Mark Collected',
                    icon: CheckCheckIcon,
                    disabled: closed,
                    onClick: () => onAction('collect', order),
                  },
            ],
          },
          {
            label: 'Print & Send',
            items: [
              {
                permission: { method: 'POST', path: '/orders/sheets' },
                label: 'Print Sheet',
                icon: PrinterIcon,
                onClick: () => {
                  toast.promise(printOrderSheets([order]), PRINT_TOAST)
                },
              },
              {
                permission: {
                  method: 'POST',
                  path: '/orders/sheet-dismissals',
                },
                label: 'No Reprint Needed',
                icon: PrinterCheckIcon,
                // Only a printed sheet that is now out of date can be waived.
                disabled:
                  reprint.isPending ||
                  !needsSheet(order) ||
                  order.sheetStatus !== 'changed',
                onClick: () => void reprint.dismiss([order]),
              },
            ],
          },
          {
            label: 'Repairs & Returns',
            items: [
              {
                permission: { method: 'POST', path: '/repairs' },
                label: 'Log Repair',
                icon: WrenchIcon,
                // A garment can only come back once it has been collected.
                disabled: !collected,
                onClick: () => onAction('repair', order),
              },
              {
                permission: collected
                  ? { method: 'POST', path: '/invoices/:id/returns' }
                  : { method: 'POST', path: '/orders/:id/cancel' },
                label: collected ? 'Return Order' : 'Cancel Order',
                icon: collected ? Undo2Icon : XIcon,
                destructive: true,
                disabled: closed,
                onClick: () => onAction('resolve', order),
              },
            ],
          },
        ]}
      />
      {move.confirmDialog}
    </>
  )
}
