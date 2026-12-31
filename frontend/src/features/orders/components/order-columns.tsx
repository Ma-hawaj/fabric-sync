import { CustomerLink } from '@/features/customers/components/customer-link'
import { PermissionGuard } from '@/components/permission-guard'
import { defineColumns } from '@/lib/define-columns'
import { searchColumn } from '@/lib/search-column'
import { Link } from '@tanstack/react-router'
import { ZapIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { StatusBadge } from '@/components/status-badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { CURRENCY } from '@/lib/currency'
import { OrderPriorityIndicator } from './order-priority-indicator'
import { OrderTableActions } from './order-table-actions'
import {
  currentStageLabel,
  hasActiveRepair,
  openRepairCount,
} from '../lib/order-tracking'
import { NextStageCell } from './next-stage-cell'
import { SheetStatusCell } from './sheet-status'
import { StageBadge } from './stage-badge'
import type { Order } from '../types/orders'
import { parseFilterDate } from '@/lib/filter-date'
import { cn } from '@/lib/utils'

/** Whole calendar days between a promised date and today; 0 when not past. */
function daysLate(promised: Date) {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.max(
    0,
    Math.round((today.getTime() - promised.getTime()) / 86_400_000),
  )
}

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

const statusOptions = [
  { label: 'Pending', value: 'pending' },
  { label: 'Ready', value: 'ready' },
  { label: 'Collected', value: 'collected' },
]

const paymentStatusOptions = [
  { label: 'Unpaid', value: 'unpaid' },
  { label: 'Partial', value: 'partial' },
  { label: 'Paid', value: 'paid' },
]

const paymentTypeLabels: Record<
  NonNullable<Order['invoicePaymentMethod']>,
  string
> = {
  benefit: 'Benefit',
  cash: 'Cash',
  card: 'Card',
  coupon: 'Coupon',
}

export function getOrderColumns(
  materialOptions: { label: string; value: string }[],
  stageOptions: { label: string; value: string }[],
  receivingOptions: { label: string; value: string }[],
  productionOptions: { label: string; value: string }[],
  onCollect: (order: Order) => void,
  onManage: (order: Order) => void,
  onMarkReady?: (order: Order) => void,
) {
  return defineColumns<Order>()([
    searchColumn<Order>('Order, invoice, customer ID, mobile or name…'),
    {
      accessorKey: 'orderNumber',
      size: 88,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Order" />
      ),
      cell: ({ row }) => (
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <Link
            to="/orders/$orderId"
            params={{ orderId: row.original.id }}
            className="font-mono font-medium text-info hover:underline"
          >
            ORD-{row.getValue<number>('orderNumber')}
          </Link>
          <OrderPriorityIndicator isUrgent={row.original.isUrgent} />
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Order',
        placeholder: 'Filter order...',
        variant: 'number',
      },
    },
    {
      accessorKey: 'invoiceNumber',
      size: 88,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Invoice" />
      ),
      cell: ({ row }) => (
        <PermissionGuard
          method="GET"
          path="/invoices/:id"
          fallback={<span>INV-{row.getValue<number>('invoiceNumber')}</span>}
        >
          <Link
            to="/invoices/$invoiceId"
            params={{ invoiceId: row.original.invoiceId }}
            className="font-mono font-medium text-info hover:underline"
          >
            INV-{row.getValue<number>('invoiceNumber')}
          </Link>
        </PermissionGuard>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Invoice',
        placeholder: 'Filter invoice...',
        variant: 'number',
      },
    },
    {
      accessorKey: 'invoiceDate',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Invoice Date" />
      ),
      cell: ({ row }) => {
        const date = row.getValue<Date>('invoiceDate')
        return <div>{date.toLocaleDateString()}</div>
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Invoice Date',
        variant: 'dateRange',
      },
    },
    {
      accessorKey: 'customerNumber',
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer ID" />
      ),
      cell: ({ row }) => (
        <CustomerLink
          customerId={row.original.customerId}
          className="font-mono font-medium"
        >
          C-{row.getValue<number>('customerNumber')}
        </CustomerLink>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Customer ID',
        placeholder: 'Filter customer number...',
        variant: 'number',
      },
    },
    {
      accessorKey: 'customerName',
      cell: ({ row }) => (
        <div
          className="truncate leading-tight"
          title={`${row.original.customerName} · ${row.original.customerMobile}`}
        >
          <CustomerLink
            customerId={row.original.customerId}
            className="block truncate font-medium"
          >
            {row.original.customerName}
          </CustomerLink>
          <span className="text-xs text-muted-foreground">
            {row.original.customerMobile}
          </span>
        </div>
      ),
      size: 190,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer Name" />
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Customer Name',
        placeholder: 'Filter customer...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'targetDate',
      size: 128,
      meta: { label: 'Promised', variant: 'dateRange' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Promised" />
      ),
      cell: ({ row }) => {
        const date = parseFilterDate(row.original.targetDate ?? undefined)
        if (!date) return <div className="text-muted-foreground">—</div>
        const late =
          row.original.status === 'pending' && row.original.outcome === 'active'
            ? daysLate(date)
            : 0
        return (
          <div className="leading-tight">
            <div className={cn(late > 0 && 'font-medium text-destructive')}>
              {date.toLocaleDateString()}
            </div>
            {late > 0 && (
              <div className="text-xs text-destructive">
                {late === 1 ? '1 day late' : `${late} days late`}
              </div>
            )}
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      accessorKey: 'sheetStatus',
      size: 196,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Sheet" />
      ),
      cell: ({ row }) => <SheetStatusCell order={row.original} />,
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Sheet',
        variant: 'multiSelect',
        options: [
          { label: 'Not printed', value: 'not_printed' },
          { label: 'Changed since print', value: 'changed' },
          { label: 'Printed', value: 'printed' },
        ],
      },
    },
    {
      id: 'next',
      size: 350,
      meta: { label: 'Next step' },
      header: 'Next step',
      cell: ({ row }) => <NextStageCell order={row.original} />,
      enableSorting: false,
      enableColumnFilter: false,
    },
    {
      accessorKey: 'customerMobile',
      size: 150,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer Mobile" />
      ),
      cell: ({ row }) => <div>{row.getValue('customerMobile')}</div>,
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Customer Mobile',
        placeholder: 'Filter mobile...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'material',
      size: 138,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Material" />
      ),
      cell: ({ row }) => (
        <div>
          {row.getValue('material')}
          {row.original.materialSource === 'customer' && (
            <div className="text-xs text-muted-foreground">
              Customer material
            </div>
          )}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Material',
        placeholder: 'Filter materials...',
        variant: 'multiSelect',
        options: materialOptions,
      },
    },
    {
      accessorKey: 'materialAmount',
      size: 90,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Quantity" />
      ),
      cell: ({ row }) => <div>{row.getValue<number>('materialAmount')} m</div>,
      enableSorting: true,
      enableColumnFilter: false,
      meta: {
        label: 'Quantity',
        variant: 'number',
      },
    },
    {
      accessorKey: 'receivingLocation',
      size: 114,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Collection branch" />
      ),
      cell: ({ row }) => (
        <div>{row.getValue<string | null>('receivingLocation') ?? '—'}</div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Collection branch',
        placeholder: 'Filter collection branches...',
        variant: 'multiSelect',
        options: receivingOptions,
      },
    },
    {
      accessorKey: 'productionLocation',
      size: 114,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Production" />
      ),
      cell: ({ row }) => {
        const location = row.getValue<string | null>('productionLocation')
        if (!location) return <div className="text-muted-foreground">—</div>
        return (
          <div>
            {location}
            {row.original.productionLocationInferred && (
              <span className="text-muted-foreground"> • inferred</span>
            )}
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Production',
        placeholder: 'Filter production...',
        variant: 'multiSelect',
        options: productionOptions,
      },
    },
    {
      accessorKey: 'price',
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Price" />
      ),
      cell: ({ row }) => (
        <div className="font-medium">
          {currencyFormatter.format(row.getValue<number>('price'))}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: false,
      meta: {
        label: 'Price',
        variant: 'number',
      },
    },
    {
      accessorKey: 'status',
      size: 144,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Collection" />
      ),
      cell: ({ row }) => {
        const status = row.getValue<Order['status']>('status')
        return (
          <StatusBadge
            tone={
              status === 'collected' || status === 'ready'
                ? 'success'
                : 'neutral'
            }
          >
            {status === 'collected'
              ? 'Collected'
              : status === 'ready'
                ? `Ready for ${row.original.collectionMethod === 'delivery' ? 'delivery' : 'pickup'}`
                : 'Pending'}
          </StatusBadge>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Collection',
        variant: 'multiSelect',
        options: statusOptions,
      },
    },
    {
      accessorKey: 'outcome',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Outcome" />
      ),
      cell: ({ row }) => (
        <Badge
          variant={row.original.outcome === 'active' ? 'outline' : 'secondary'}
          className="capitalize"
        >
          {row.original.outcome}
        </Badge>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Outcome',
        variant: 'multiSelect',
        options: [
          { label: 'Active', value: 'active' },
          { label: 'Cancelled', value: 'cancelled' },
          { label: 'Returned', value: 'returned' },
        ],
      },
    },
    {
      accessorKey: 'collectedAt',
      meta: { label: 'Collected At', variant: 'dateRange' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Collected At" />
      ),
      cell: ({ row }) => {
        const collectedAt = row.getValue<Date | null>('collectedAt')
        if (!collectedAt) return <div className="text-muted-foreground">—</div>
        return <div>{collectedAt.toLocaleString()}</div>
      },
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      accessorKey: 'readyAt',
      meta: { label: 'Ready Since', variant: 'dateRange' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Ready Since" />
      ),
      cell: ({ row }) => {
        const readyAt = row.original.readyAt
        if (!readyAt) return <div className="text-muted-foreground">—</div>
        return <div>{new Date(readyAt).toLocaleString()}</div>
      },
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      accessorKey: 'isUrgent',
      size: 96,
      meta: {
        label: 'Urgent',
        variant: 'boolean',
        options: [
          { label: 'Yes', value: 'true' },
          { label: 'No', value: 'false' },
        ],
      },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Urgent" />
      ),
      cell: ({ row }) =>
        row.original.isUrgent ? (
          <StatusBadge tone="warning">
            <ZapIcon className="fill-current" aria-hidden="true" />
            Urgent
          </StatusBadge>
        ) : (
          <div className="text-muted-foreground">—</div>
        ),
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      // Hidden by default; it exists so the Production dashboard's links,
      // which leave out garments back for a repair, open here with that rule
      // in place and editable.
      id: 'hasActiveRepair',
      accessorFn: hasActiveRepair,
      size: 110,
      meta: {
        label: 'Active repair',
        variant: 'boolean',
        options: [
          { label: 'Yes', value: 'true' },
          { label: 'No', value: 'false' },
        ],
      },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Active repair" />
      ),
      cell: ({ row }) =>
        hasActiveRepair(row.original) ? (
          <StatusBadge tone="warning">In repair</StatusBadge>
        ) : (
          <div className="text-muted-foreground">—</div>
        ),
      enableSorting: false,
      enableColumnFilter: true,
    },
    {
      id: 'stage',
      accessorFn: currentStageLabel,
      size: 164,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Stage" />
      ),
      cell: ({ row }) => {
        const label = row.getValue<string>('stage')
        const current = row.original.stages.find(
          (entry) => entry.applicable && entry.status === 'pending',
        )
        return (
          <div className="flex items-center gap-2 overflow-hidden">
            <StageBadge label={label} />
            {current?.assigneeName && (
              <span
                className="truncate text-xs text-muted-foreground"
                title={current.assigneeName}
              >
                {current.assigneeName}
              </span>
            )}
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Stage',
        placeholder: 'Filter stage...',
        variant: 'multiSelect',
        options: stageOptions,
      },
    },
    {
      id: 'repairs',
      accessorFn: openRepairCount,
      size: 80,
      meta: { label: 'Repairs' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Repairs" />
      ),
      cell: ({ row }) => {
        const open = row.getValue<number>('repairs')
        const total = row.original.repairs.length
        if (total === 0) return <div className="text-muted-foreground">—</div>
        return (
          <StatusBadge tone={open > 0 ? 'warning' : 'neutral'}>
            {open > 0 ? `${open} open` : `${total} closed`}
          </StatusBadge>
        )
      },
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      id: 'balanceDue',
      // Server-computed: the total less gift card tender and every payment.
      accessorFn: (order) => order.invoiceBalanceDue,
      size: 116,
      meta: { label: 'Balance Due', variant: 'number' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Balance Due" />
      ),
      cell: ({ row }) => (
        <div className="font-medium">
          {currencyFormatter.format(row.getValue<number>('balanceDue'))}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      accessorKey: 'invoicePaymentStatus',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Payment Status" />
      ),
      cell: ({ row }) => {
        const status = row.getValue<Order['invoicePaymentStatus']>(
          'invoicePaymentStatus',
        )
        const label =
          status === 'paid'
            ? 'Paid'
            : status === 'partial'
              ? 'Partial'
              : 'Unpaid'
        return (
          <StatusBadge
            tone={
              status === 'paid'
                ? 'success'
                : status === 'partial'
                  ? 'warning'
                  : 'danger'
            }
          >
            {label}
          </StatusBadge>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Payment Status',
        variant: 'multiSelect',
        options: paymentStatusOptions,
      },
    },
    {
      id: 'paymentMethod',
      accessorFn: (order) => order.invoicePaymentMethod,
      meta: { label: 'Payment method' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Payment Method" />
      ),
      cell: ({ row }) => {
        const type =
          row.getValue<Order['invoicePaymentMethod']>('paymentMethod')
        return <div>{type ? paymentTypeLabels[type] : '—'}</div>
      },
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const order = row.original
        return (
          <OrderTableActions
            order={order}
            onManage={onManage}
            onCollect={onCollect}
            onMarkReady={onMarkReady}
          />
        )
      },
    },
  ])
}
