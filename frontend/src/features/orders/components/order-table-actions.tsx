import { Link } from '@tanstack/react-router'
import {
  CheckIcon,
  EyeIcon,
  FileDownIcon,
  ListChecksIcon,
  SkipForwardIcon,
  Undo2Icon,
} from 'lucide-react'
import { toast } from 'sonner'
import { RowActions } from '@/components/data-table/row-actions'
import { printOrderDocument } from '../lib/print-order'
import { lastRecordedStage, nextStage } from '../lib/order-tracking'
import { useRecordStage } from '../hooks/use-record-stage'
import type { Order } from '../types/orders'

export function OrderTableActions({
  order,
  onManage,
  onCollect,
}: {
  order: Order
  onManage: (order: Order) => void
  onCollect: (order: Order) => void
}) {
  const { record } = useRecordStage()
  const next = nextStage(order)
  const last = lastRecordedStage(order)
  const stagePermission = {
    method: 'POST',
    path: '/orders/:id/stages/:stageId',
  }
  return (
    <RowActions
      items={[
        {
          permission: { method: 'GET', path: '/orders/:id' },
          label: 'Manage Order',
          icon: ListChecksIcon,
          onClick: () => onManage(order),
        },
        {
          permission: { method: 'GET', path: '/orders/:id' },
          label: 'View Details',
          icon: EyeIcon,
          render: <Link to="/orders/$orderId" params={{ orderId: order.id }} />,
        },
        {
          permission: { method: 'GET', path: '/orders/:id/document' },
          label: 'Export PDF',
          icon: FileDownIcon,
          onClick: () => {
            toast.promise(printOrderDocument(order.id), {
              loading: 'Preparing the order...',
              success: 'Order ready to print.',
              error: 'Could not prepare this order. Please try again.',
            })
          },
        },
        {
          permission: stagePermission,
          label: next ? `Skip ${next.name}` : 'Skip stage',
          icon: SkipForwardIcon,
          disabled: !next,
          onClick: () => next && void record(order, next, 'skipped'),
          separatorBefore: true,
        },
        {
          permission: stagePermission,
          label: last ? `Undo ${last.name}` : 'Undo stage',
          icon: Undo2Icon,
          disabled: !last,
          onClick: () => last && void record(order, last, 'pending'),
        },
        {
          permission: { method: 'POST', path: '/orders/:id/collect' },
          label: order.status === 'collected' ? 'Collected' : 'Mark Collected',
          icon: CheckIcon,
          disabled:
            order.status === 'collected' ||
            order.outcome === 'cancelled' ||
            order.outcome === 'returned',
          onClick: () => onCollect(order),
          separatorBefore: true,
        },
      ]}
    />
  )
}
