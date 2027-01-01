import { viewCustomerAction } from '@/features/customers/components/view-customer-action'
import { CustomerLink } from '@/features/customers/components/customer-link'
import type { ColumnDef } from '@tanstack/react-table'
import { Link } from '@tanstack/react-router'
import {
  BellRingIcon,
  CheckCheckIcon,
  EyeIcon,
  FileDownIcon,
  ListChecksIcon,
  PackageCheckIcon,
  PlayIcon,
  PrinterIcon,
  ReceiptTextIcon,
  XIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PermissionGuard } from '@/components/permission-guard'
import { RoleGuard } from '@/components/role-guard'
import { StatusBadge } from '@/components/status-badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import { CURRENCY } from '@/lib/currency'
import { isRepairFinished, repairStatusLabel } from '../lib/order-tracking'
import type { RepairListItem, RepairStatus } from '../types/orders'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

// Shared by the status column: the toolbar hands over a string[] and an empty
// selection means "no filter".
function matchesAnySelected(cellValue: string[], filterValue: unknown) {
  if (
    !filterValue ||
    (Array.isArray(filterValue) && filterValue.length === 0)
  ) {
    return true
  }
  return (filterValue as string[]).some((value) => cellValue.includes(value))
}

const statusOptions = [
  { label: 'Open', value: 'open' },
  { label: 'In progress', value: 'in_progress' },
  { label: 'Ready', value: 'completed' },
  { label: 'Collected', value: 'received' },
  { label: 'Cancelled', value: 'cancelled' },
]

const PAYMENT_TONE = {
  unpaid: 'danger',
  partial: 'warning',
  paid: 'success',
} as const

export interface RepairColumnHandlers {
  onManageOrder: (repair: RepairListItem) => void
  onNotify: (repair: RepairListItem) => void
  onReceive: (repair: RepairListItem) => void
  onPrintInvoice: (repair: RepairListItem) => void
  onPrintSlip: (repair: RepairListItem) => void
  onSetStatus: (repair: RepairListItem, status: RepairStatus) => void
}

/** A premade item has no order; its sale invoice is where it came from. */
function SaleLink({ repair }: { repair: RepairListItem }) {
  const label = `INV-${repair.invoiceNumber}`
  return (
    <PermissionGuard
      method="GET"
      path="/invoices/:id"
      fallback={<span className="font-mono">{label}</span>}
    >
      <Link
        to="/invoices/$invoiceId"
        params={{ invoiceId: repair.invoiceId }}
        className="font-mono text-info hover:underline"
      >
        {label}
      </Link>
    </PermissionGuard>
  )
}

export function getRepairColumns({
  onManageOrder,
  onNotify,
  onReceive,
  onPrintInvoice,
  onPrintSlip,
  onSetStatus,
}: RepairColumnHandlers): ColumnDef<RepairListItem, any>[] {
  return [
    {
      accessorKey: 'orderNumber',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Order" />
      ),
      cell: ({ row }) => {
        const { orderId, orderNumber } = row.original
        return orderId ? (
          <Link
            to="/orders/$orderId"
            params={{ orderId }}
            className="font-mono font-medium text-info hover:underline"
          >
            ORD-{orderNumber}
          </Link>
        ) : (
          <SaleLink repair={row.original} />
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      filterFn: (row, columnId, filterValue) => {
        const val = row.getValue<number | null>(columnId)
        return String(val).includes(String(filterValue))
      },
      meta: {
        label: 'Order',
        placeholder: 'Filter order...',
        variant: 'number',
      },
    },
    {
      accessorKey: 'garment',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Garment" />
      ),
      cell: ({ row }) => (
        <div className="max-w-56">
          <div className="truncate">{row.original.garment}</div>
          {row.original.productItemId && (
            <div className="text-xs text-muted-foreground">Premade</div>
          )}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Garment',
        placeholder: 'Filter garment...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'repairInvoiceNumber',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Repair no." />
      ),
      cell: ({ row }) => (
        <PermissionGuard
          method="GET"
          path="/invoices/:id"
          fallback={
            <span className="font-mono">
              REP-{row.original.repairInvoiceNumber}
            </span>
          }
        >
          <Link
            to="/invoices/$invoiceId"
            params={{ invoiceId: row.original.repairInvoiceId }}
            className="font-mono text-info hover:underline"
          >
            REP-{row.original.repairInvoiceNumber}
          </Link>
        </PermissionGuard>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Repair no.',
        placeholder: 'Filter repair no...',
        variant: 'number',
      },
    },
    {
      accessorKey: 'customerName',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer" />
      ),
      cell: ({ row }) => (
        <CustomerLink customerId={row.original.customerId}>
          {row.original.customerName}
        </CustomerLink>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      filterFn: (row, columnId, filterValue) => {
        const val = row.getValue<string>(columnId)
        return val.toLowerCase().includes(String(filterValue).toLowerCase())
      },
      meta: {
        label: 'Customer',
        placeholder: 'Filter customer...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'customerMobile',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer number" />
      ),
      cell: ({ row }) => <div>{row.getValue('customerMobile')}</div>,
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Customer number',
        placeholder: 'Filter mobile...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'reason',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Reason" />
      ),
      cell: ({ row }) => (
        <div className="max-w-56 truncate">{row.getValue('reason')}</div>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      filterFn: (row, columnId, filterValue) => {
        const val = row.getValue<string>(columnId)
        return val.toLowerCase().includes(String(filterValue).toLowerCase())
      },
      meta: {
        label: 'Reason',
        placeholder: 'Filter reason...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'reportedOn',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Reported" />
      ),
      cell: ({ row }) => (
        <div>
          {new Date(row.getValue<string>('reportedOn')).toLocaleDateString()}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      id: 'status',
      accessorFn: (repair) => [repair.status],
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Status" />
      ),
      cell: ({ row }) => {
        const status = row.original.status
        return (
          <StatusBadge tone={isRepairFinished(status) ? 'neutral' : 'warning'}>
            {repairStatusLabel(status)}
          </StatusBadge>
        )
      },
      enableSorting: false,
      enableColumnFilter: true,
      filterFn: (row, columnId, filterValue) =>
        matchesAnySelected(row.getValue<string[]>(columnId), filterValue),
      meta: {
        label: 'Status',
        placeholder: 'Filter status...',
        variant: 'multiSelect',
        options: statusOptions,
      },
    },
    {
      accessorKey: 'charge',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Charge" />
      ),
      cell: ({ row }) => (
        <div className="font-medium">
          {currencyFormatter.format(row.getValue<number>('charge'))}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      id: 'payment',
      accessorFn: (repair) => repair.paymentStatus,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Payment" />
      ),
      cell: ({ row }) => {
        const repair = row.original
        return (
          <div className="space-y-0.5">
            <StatusBadge
              tone={PAYMENT_TONE[repair.paymentStatus]}
              className="capitalize"
            >
              {repair.status === 'cancelled'
                ? 'Cancelled'
                : repair.paymentStatus}
            </StatusBadge>
            {repair.balanceDue > 0 && repair.status !== 'cancelled' && (
              <div className="text-xs text-muted-foreground">
                {currencyFormatter.format(repair.balanceDue)} due
              </div>
            )}
          </div>
        )
      },
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Payment',
        placeholder: 'Filter payment...',
        variant: 'multiSelect',
        options: [
          { label: 'Unpaid', value: 'unpaid' },
          { label: 'Partial', value: 'partial' },
          { label: 'Paid', value: 'paid' },
        ],
      },
    },
    {
      id: 'handover',
      accessorFn: (repair) =>
        repair.status === 'received'
          ? repair.balanceDue > 0
            ? `Collected · ${currencyFormatter.format(repair.balanceDue)} due`
            : `Collected · REP-${repair.repairInvoiceNumber}`
          : repair.fixedMeasurementId
            ? 'Fix recorded'
            : '—',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Handover" />
      ),
      cell: ({ row }) => (
        <div className="text-muted-foreground">
          {row.getValue<string>('handover')}
        </div>
      ),
      enableSorting: false,
      enableColumnFilter: false,
    },
    {
      id: 'next',
      header: 'Next step',
      cell: ({ row }) => {
        const repair = row.original
        if (repair.status === 'open' || repair.status === 'in_progress') {
          const ready = repair.status === 'in_progress'
          return (
            <RoleGuard role="production">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  onSetStatus(repair, ready ? 'completed' : 'in_progress')
                }
              >
                {ready ? 'Mark ready' : 'Start'}
              </Button>
            </RoleGuard>
          )
        }
        if (repair.status === 'completed') {
          return (
            <PermissionGuard method="POST" path="/repairs/:repairId/receive">
              <Button size="sm" onClick={() => onReceive(repair)}>
                Collect
              </Button>
            </PermissionGuard>
          )
        }
        return null
      },
      enableSorting: false,
      enableColumnFilter: false,
    },
    {
      id: 'actions',
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const repair = row.original
        const canReceive = repair.status === 'completed'
        return (
          <RowActions
            groups={[
              {
                label: 'View & Edit',
                items: [
                  repair.orderId
                    ? {
                        label: 'Manage Order',
                        permission: { method: 'GET', path: '/orders/:id' },
                        icon: ListChecksIcon,
                        onClick: () => onManageOrder(repair),
                      }
                    : null,
                  // A premade item has no order; its sale is where it came from.
                  repair.orderId
                    ? {
                        label: 'View Order',
                        permission: { method: 'GET', path: '/orders/:id' },
                        icon: EyeIcon,
                        render: (
                          <Link
                            to="/orders/$orderId"
                            params={{ orderId: repair.orderId }}
                          />
                        ),
                      }
                    : {
                        label: 'View Sale Invoice',
                        permission: { method: 'GET', path: '/invoices/:id' },
                        icon: EyeIcon,
                        render: (
                          <Link
                            to="/invoices/$invoiceId"
                            params={{ invoiceId: repair.invoiceId }}
                          />
                        ),
                      },
                  {
                    label: 'View Repair Invoice',
                    permission: { method: 'GET', path: '/invoices/:id' },
                    icon: ReceiptTextIcon,
                    render: (
                      <Link
                        to="/invoices/$invoiceId"
                        params={{ invoiceId: repair.repairInvoiceId }}
                      />
                    ),
                  },
                  viewCustomerAction([
                    {
                      customerId: repair.customerId,
                      name: repair.customerName,
                    },
                  ]),
                ],
              },
              {
                label: 'Repair',
                items: [
                  {
                    label: 'Start Work',
                    role: 'production',
                    permission: {
                      method: 'PATCH',
                      path: '/repairs/:repairId',
                    },
                    icon: PlayIcon,
                    disabled: repair.status !== 'open',
                    onClick: () => onSetStatus(repair, 'in_progress'),
                  },
                  {
                    label: 'Mark Ready',
                    role: 'production',
                    permission: {
                      method: 'PATCH',
                      path: '/repairs/:repairId',
                    },
                    icon: PackageCheckIcon,
                    disabled:
                      repair.status !== 'open' &&
                      repair.status !== 'in_progress',
                    onClick: () => onSetStatus(repair, 'completed'),
                  },
                  {
                    label: 'Notify Ready for Pickup',
                    permission: {
                      method: 'POST',
                      path: '/invoices/:id/notifications',
                    },
                    icon: BellRingIcon,
                    disabled: !canReceive,
                    onClick: () => onNotify(repair),
                  },
                  {
                    label: 'Mark Collected',
                    permission: {
                      method: 'POST',
                      path: '/repairs/:repairId/receive',
                    },
                    icon: CheckCheckIcon,
                    disabled: !canReceive,
                    onClick: () => onReceive(repair),
                  },
                ],
              },
              {
                label: 'Print & Send',
                items: [
                  {
                    label: 'Print Invoice',
                    permission: {
                      method: 'GET',
                      path: '/invoices/:id/document',
                    },
                    icon: FileDownIcon,
                    onClick: () => onPrintInvoice(repair),
                  },
                  {
                    label: 'Print Repair Slip',
                    permission: {
                      method: 'GET',
                      path: '/repairs/:repairId/document',
                    },
                    icon: PrinterIcon,
                    onClick: () => onPrintSlip(repair),
                  },
                ],
              },
              {
                label: 'Status',
                items: [
                  {
                    label: 'Cancel Repair',
                    role: 'sales',
                    permission: {
                      method: 'PATCH',
                      path: '/repairs/:repairId',
                    },
                    icon: XIcon,
                    destructive: true,
                    disabled: isRepairFinished(repair.status),
                    onClick: () => onSetStatus(repair, 'cancelled'),
                  },
                ],
              },
            ]}
          />
        )
      },
    },
  ]
}
