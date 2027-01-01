import { viewCustomerAction } from '@/features/customers/components/view-customer-action'
import { CustomerLink } from '@/features/customers/components/customer-link'
import { formatDistanceToNow } from 'date-fns'
import { Link } from '@tanstack/react-router'
import { BellOffIcon, ExternalLinkIcon, RotateCcwIcon } from 'lucide-react'
import { RowActions } from '@/components/data-table/row-actions'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { defineColumns } from '@/lib/define-columns'
import {
  attentionLabels,
  attentionLabel,
  attentionTones,
  canDismiss,
  needsDeliveryCheck,
  notificationTypeLabels,
  notificationTypeOptions,
  unsentNotificationLabels,
} from './attention-labels'
import type { NotificationAttentionRow } from './types'

function NotificationReference({ item }: { item: NotificationAttentionRow }) {
  const linkClass = 'font-mono font-medium text-info hover:underline'
  return (
    <div className="space-y-1">
      {item.kind === 'repair_ready' && item.orderId ? (
        <Link
          className={linkClass}
          to="/orders/$orderId"
          params={{ orderId: item.orderId }}
        >
          {item.reference}
        </Link>
      ) : item.kind === 'gift_card' && item.giftCardCode ? (
        <Link
          className={linkClass}
          to="/gift-cards/$code"
          params={{ code: item.giftCardCode }}
        >
          {item.reference}
        </Link>
      ) : item.invoiceId ? (
        <Link
          className={linkClass}
          to="/invoices/$invoiceId"
          params={{ invoiceId: item.invoiceId }}
        >
          {item.reference}
        </Link>
      ) : (
        item.reference
      )}
      <p className="text-xs text-muted-foreground sm:hidden">
        {notificationTypeLabels[item.kind]}
      </p>
    </div>
  )
}

export function getAttentionColumns({
  onReview,
  onPreview,
  onDismiss,
}: {
  onReview: (row: NotificationAttentionRow) => void
  onPreview: (row: NotificationAttentionRow) => void
  onDismiss: (row: NotificationAttentionRow, dismissed: boolean) => void
}) {
  return defineColumns<NotificationAttentionRow>()([
    {
      accessorKey: 'reference',
      size: 150,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Reference" />
      ),
      cell: ({ row }) => <NotificationReference item={row.original} />,
      enableColumnFilter: true,
      meta: {
        label: 'Reference',
        variant: 'text',
        placeholder: 'Invoice or gift card…',
      },
    },
    {
      id: 'customerName',
      accessorFn: (row) => row.customers.map((c) => c.name).join(', '),
      size: 220,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer" />
      ),
      cell: ({ row }) => (
        <div className="space-y-1">
          {row.original.customers.map((c) => (
            <div key={c.id}>
              <CustomerLink
                customerId={c.customerId}
                className="block font-medium"
              >
                {c.name}
              </CustomerLink>
              <p dir="ltr" className="text-xs text-muted-foreground">
                {c.mobileNo || 'No mobile number'}
              </p>
            </div>
          ))}
        </div>
      ),
      enableColumnFilter: true,
      meta: {
        label: 'Customer',
        variant: 'text',
        placeholder: 'Search customer…',
      },
    },
    {
      accessorKey: 'kind',
      size: 160,
      header: 'Notification type',
      cell: ({ row }) => notificationTypeLabels[row.original.kind],
      enableColumnFilter: true,
      enableHiding: false,
      meta: {
        label: 'Notification type',
        variant: 'multiSelect',
        options: notificationTypeOptions,
      },
    },
    {
      accessorKey: 'status',
      size: 235,
      header: 'Status',
      cell: ({ row }) => {
        const item = row.original
        return (
          <div className="space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
              <StatusBadge tone={attentionTones[item.status]}>
                {attentionLabel(item)}
              </StatusBadge>
              {item.dismissedAt && (
                <StatusBadge tone="neutral">Dismissed</StatusBadge>
              )}
            </div>
            {item.previousVersion && (
              <button
                className="block max-w-full whitespace-normal text-start text-xs text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground"
                onClick={() => onReview(item)}
              >
                Previous version: {attentionLabels[item.previousVersion.status]}
              </button>
            )}
            {item.status === 'failed' && (
              <p className="text-xs text-muted-foreground">
                {item.failedCount} of {item.recipientCount} recipients failed
              </p>
            )}
            {item.status === 'delivered' && (
              <p className="text-xs text-muted-foreground">
                {item.deliveredCount} of {item.recipientCount} delivered
              </p>
            )}
            {item.status === 'not_sent' && !item.previousVersion && (
              <p className="text-xs text-muted-foreground">
                {unsentNotificationLabels[item.kind]}
              </p>
            )}
            {item.errorMessage && item.status !== 'not_sent' && (
              <p
                className="max-w-56 truncate text-xs text-muted-foreground"
                title={item.errorMessage}
              >
                {item.errorMessage}
              </p>
            )}
          </div>
        )
      },
      enableColumnFilter: false,
      meta: { label: 'Status' },
    },
    {
      accessorKey: 'waitingSince',
      size: 165,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Waiting since" />
      ),
      cell: ({ row }) => (
        <time
          dateTime={row.original.waitingSince}
          title={new Date(row.original.waitingSince).toLocaleString()}
        >
          {formatDistanceToNow(new Date(row.original.waitingSince), {
            addSuffix: true,
          })}
        </time>
      ),
      enableColumnFilter: true,
      meta: { label: 'Waiting since', variant: 'dateRange' },
    },
    {
      accessorKey: 'branchName',
      size: 160,
      header: 'Branch',
      cell: ({ row }) => row.original.branchName ?? '—',
      enableColumnFilter: true,
      meta: { label: 'Branch', variant: 'text', placeholder: 'Filter branch…' },
    },
    {
      id: 'actions',
      size: 160,
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => {
        const item = row.original
        const preview =
          item.status === 'not_sent' &&
          item.eligible &&
          !needsDeliveryCheck(item)
        const dismissal = {
          method: item.dismissedAt ? 'DELETE' : 'POST',
          path: '/notifications/requests/:id/dismissal',
        }
        const open = openTarget(item)
        return (
          <div className="flex items-center justify-between gap-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => (preview ? onPreview(item) : onReview(item))}
            >
              {preview
                ? item.previousVersion
                  ? 'Preview update'
                  : 'Preview & send'
                : 'Review'}
            </Button>
            <RowActions
              groups={[
                {
                  label: 'View',
                  items: [
                    open && {
                      label: open.label,
                      icon: ExternalLinkIcon,
                      permission: open.permission,
                      render: open.link,
                    },
                    viewCustomerAction(item.customers),
                  ],
                },
                {
                  label: 'Message',
                  items: [
                    canDismiss(item) && {
                      label: "Don't Send",
                      icon: BellOffIcon,
                      permission: dismissal,
                      destructive: true,
                      onClick: () => onDismiss(item, true),
                    },
                    !!item.dismissedAt && {
                      label: 'Restore to Queue',
                      icon: RotateCcwIcon,
                      permission: dismissal,
                      onClick: () => onDismiss(item, false),
                    },
                  ],
                },
              ]}
            />
          </div>
        )
      },
      enableSorting: false,
      enableHiding: false,
      meta: { label: 'Actions' },
    },
  ])
}

function openTarget(item: NotificationAttentionRow) {
  if (item.kind === 'repair_ready' && item.orderId)
    return {
      label: 'View Order',
      permission: { method: 'GET', path: '/orders/:id' },
      link: <Link to="/orders/$orderId" params={{ orderId: item.orderId }} />,
    }
  if (item.kind === 'gift_card' && item.giftCardCode)
    return {
      label: 'View Gift Card',
      permission: { method: 'GET', path: '/gift-cards/by-code/:code' },
      link: (
        <Link to="/gift-cards/$code" params={{ code: item.giftCardCode }} />
      ),
    }
  if (item.invoiceId)
    return {
      label: 'View Invoice',
      permission: { method: 'GET', path: '/invoices/:id' },
      link: (
        <Link
          to="/invoices/$invoiceId"
          params={{ invoiceId: item.invoiceId }}
        />
      ),
    }
  return null
}
