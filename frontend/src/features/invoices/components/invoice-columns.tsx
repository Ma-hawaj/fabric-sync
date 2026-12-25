import { CustomerLink } from '@/features/customers/components/customer-link'
import { viewCustomerAction } from '@/features/customers/components/view-customer-action'
import { invoiceReference } from '@/features/invoices/lib/invoice-reference'
import {
  ReadinessBadge,
  canMarkInvoiceReady,
  canNotifyInvoiceReady,
} from '@/features/notifications/readiness-controls'
import { defineColumns } from '@/lib/define-columns'
import { searchColumn } from '@/lib/search-column'
import { Link } from '@tanstack/react-router'
import { StaffName } from '@/features/users/components/staff-name'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  BanknoteArrowDownIcon,
  BellRingIcon,
  CheckCheckIcon,
  EyeIcon,
  FileDownIcon,
  ListChecksIcon,
  PackageCheckIcon,
  PencilIcon,
  PrinterIcon,
  SendIcon,
  Undo2Icon,
  WalletIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { StatusBadge } from '@/components/status-badge'
import type { StatusTone } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import { CURRENCY } from '@/lib/currency'
import type { Invoice, PaymentStatus } from '../types/invoices'

const paymentTypeLabels: Record<
  NonNullable<Invoice['paymentMethod']>,
  string
> = {
  benefit: 'Benefit',
  cash: 'Cash',
  card: 'Card',
  coupon: 'Coupon',
}

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

const PAYMENT_STATUS_TONE: Record<PaymentStatus, StatusTone> = {
  unpaid: 'danger',
  partial: 'warning',
  paid: 'success',
}

/** What an invoice row's menu asks its page to do. */
export type InvoiceAction =
  | 'ready'
  | 'notify'
  | 'collect'
  | 'payment'
  | 'refund'
  | 'return'
  | 'export'
  | 'print'
  | 'send'

/** Build invoice columns that distinguish transaction totals from merchandise sales. */
export const getInvoiceColumns = (
  materialOptions: { label: string; value: string }[],
  receivingOptions: { label: string; value: string }[],
  productionOptions: { label: string; value: string }[],
  onAction: (action: InvoiceAction, invoice: Invoice) => void,
) =>
  defineColumns<Invoice>()([
    searchColumn<Invoice>('Invoice, order, customer ID, mobile or name…'),
    {
      id: 'expand',
      minSize: 48,
      meta: { label: 'Expand' },
      header: () => <span className="sr-only">Order breakdown</span>,
      cell: ({ row }) =>
        row.getCanExpand() ? (
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={`${row.getIsExpanded() ? 'Hide' : 'Show'} orders for invoice ${invoiceReference(row.original.kind, row.original.invoiceNumber)}`}
            aria-expanded={row.getIsExpanded()}
            aria-controls={`invoice-orders-${row.original.id}`}
            onClick={row.getToggleExpandedHandler()}
          >
            {row.getIsExpanded() ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </Button>
        ) : null,
      enableSorting: false,
      enableHiding: false,
      size: 40,
    },
    {
      accessorKey: 'invoiceNumber',
      size: 88,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Invoice" />
      ),
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <Link
            to="/invoices/$invoiceId"
            params={{ invoiceId: row.original.id }}
            className="font-mono font-medium text-info hover:underline"
          >
            {invoiceReference(
              row.original.kind,
              row.getValue<number>('invoiceNumber'),
            )}
          </Link>
        </div>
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
      accessorKey: 'kind',
      size: 90,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Type" />
      ),
      cell: ({ row }) =>
        row.original.kind === 'repair' ? (
          <StatusBadge tone="info">Repair</StatusBadge>
        ) : (
          <span className="text-muted-foreground">Sale</span>
        ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Type',
        placeholder: 'Filter type...',
        variant: 'multiSelect',
        options: [
          { label: 'Sale', value: 'sale' },
          { label: 'Repair', value: 'repair' },
        ],
      },
    },
    {
      id: 'date',
      accessorFn: (invoice) => new Date(invoice.date),
      size: 154,
      meta: { label: 'Date', variant: 'dateRange' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Date" />
      ),
      cell: ({ row }) => {
        const value = row.getValue<Date>('date')
        return (
          <div className="leading-tight">
            <div>
              {value.toLocaleDateString(undefined, {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              })}
            </div>
            <div className="text-xs text-muted-foreground">
              {value.toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </div>
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      accessorKey: 'createdBy',
      size: 160,
      meta: { label: 'Created by' },
      header: 'Created by',
      cell: ({ row }) => <StaffName userId={row.original.createdBy} />,
      enableSorting: false,
      enableColumnFilter: false,
    },
    {
      id: 'targetDate',
      accessorFn: (invoice) =>
        invoice.targetDate ? new Date(invoice.targetDate) : null,
      size: 128,
      meta: { label: 'Target date', variant: 'dateRange' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Target Date" />
      ),
      cell: ({ row }) => {
        const value = row.getValue<Date | null>('targetDate')
        return <div>{value ? value.toLocaleDateString() : '—'}</div>
      },
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      // An invoice can carry several customers, so this matches when any of
      // them has the number (`&&` on the server's `customer_numbers` array).
      id: 'customerNumber',
      accessorFn: (invoice) =>
        invoice.customers
          .flatMap((c) =>
            c.customerNumber == null ? [] : [`C-${c.customerNumber}`],
          )
          .join(', '),
      size: 120,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer ID" />
      ),
      cell: ({ row }) => {
        const numbered = row.original.customers.filter(
          (customer) => customer.customerNumber != null,
        )
        if (numbered.length === 0)
          return <span className="text-muted-foreground">—</span>
        return (
          <div className="space-y-1">
            {numbered.map((customer) => (
              <div key={customer.customerNumber}>
                <CustomerLink
                  customerId={customer.customerId}
                  className="font-mono font-medium"
                >
                  C-{customer.customerNumber}
                </CustomerLink>
              </div>
            ))}
          </div>
        )
      },
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Customer ID',
        placeholder: 'Filter customer number...',
        variant: 'number',
      },
    },
    {
      id: 'customerName',
      accessorFn: (invoice) => invoice.customers.map((c) => c.name).join(', '),
      size: 190,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customers" />
      ),
      cell: ({ row }) => (
        <div className="min-w-40 space-y-2">
          {row.original.customers.length === 0 ? (
            <span className="text-muted-foreground">Walk-in customer</span>
          ) : (
            row.original.customers.map((customer) => (
              <div key={JSON.stringify([customer.name, customer.mobileNo])}>
                <CustomerLink
                  customerId={customer.customerId}
                  className="font-medium"
                >
                  {customer.name}
                </CustomerLink>
                <div dir="ltr" className="text-xs text-muted-foreground">
                  {customer.mobileNo}
                </div>
              </div>
            ))
          )}
        </div>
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
      accessorKey: 'collected',
      size: 132,
      meta: { label: 'Collected' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Collected" />
      ),
      cell: ({ row }) => {
        const { orderCount, collectedOrderCount } = row.original
        if (orderCount === 0)
          return (
            <span className="text-muted-foreground">No tailoring orders</span>
          )
        return (
          <StatusBadge
            tone={collectedOrderCount === orderCount ? 'success' : 'neutral'}
          >
            {collectedOrderCount} of {orderCount} collected
          </StatusBadge>
        )
      },
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      id: 'customerMobile',
      accessorFn: (invoice) =>
        invoice.customers.map((c) => c.mobileNo).join(', '),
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
      accessorKey: 'itemCount',
      size: 80,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Items" />
      ),
      cell: ({ row }) => <div>{row.getValue('itemCount')}</div>,
      enableSorting: true,
      enableColumnFilter: false,
      meta: {
        label: 'Items',
        variant: 'number',
      },
    },
    {
      accessorKey: 'materials',
      size: 180,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Materials" />
      ),
      cell: ({ row }) => {
        const materials = row.getValue<string[]>('materials')
        return (
          <div className="flex flex-wrap gap-1">
            {materials.map((material) => (
              <Badge key={material} variant="secondary">
                {material}
              </Badge>
            ))}
          </div>
        )
      },
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Materials',
        placeholder: 'Filter materials...',
        variant: 'multiSelect',
        options: materialOptions,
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
      accessorKey: 'productionLocations',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Production" />
      ),
      cell: ({ row }) => {
        const locations = row.getValue<string[]>('productionLocations')
        if (locations.length === 0)
          return <div className="text-muted-foreground">—</div>
        return (
          <div className="flex flex-wrap gap-1">
            {locations.map((location) => (
              <Badge key={location} variant="outline">
                {location}
              </Badge>
            ))}
          </div>
        )
      },
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Production',
        placeholder: 'Filter production...',
        variant: 'multiSelect',
        options: productionOptions,
      },
    },
    {
      accessorKey: 'collectionMethod',
      size: 125,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Collection Method" />
      ),
      cell: ({ row }) => (
        <span>
          {row.original.collectionMethod === 'delivery' ? 'Delivery' : 'Pickup'}
        </span>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Collection Method',
        variant: 'multiSelect',
        options: [
          { label: 'Delivery', value: 'delivery' },
          { label: 'Pickup', value: 'pickup' },
        ],
      },
    },
    {
      accessorKey: 'paymentStatus',
      size: 120,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Payment" />
      ),
      cell: ({ row }) => {
        const status = row.getValue<PaymentStatus>('paymentStatus')
        return (
          <StatusBadge
            tone={PAYMENT_STATUS_TONE[status]}
            className="capitalize"
          >
            {status}
          </StatusBadge>
        )
      },
      enableSorting: true,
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
      id: 'paymentMethod',
      // The most recent payment's method, worked out server-side from the
      // ledger.
      accessorFn: (invoice) => invoice.paymentMethod,
      meta: { label: 'Payment method' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Payment Method" />
      ),
      cell: ({ row }) => {
        const type = row.getValue<Invoice['paymentMethod']>('paymentMethod')
        return <div>{type ? paymentTypeLabels[type] : '—'}</div>
      },
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      id: 'lastCollectedAt',
      accessorFn: (invoice) =>
        invoice.lastCollectedAt ? new Date(invoice.lastCollectedAt) : null,
      meta: { label: 'Last collected', variant: 'dateRange' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Last Collected" />
      ),
      cell: ({ row }) => {
        const lastCollected = row.getValue<Date | null>('lastCollectedAt')
        if (!lastCollected)
          return <div className="text-muted-foreground">—</div>
        return <div>{lastCollected.toLocaleString()}</div>
      },
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      accessorKey: 'amountPaid',
      size: 116,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Net Paid" />
      ),
      cell: ({ row }) => (
        <div className="text-end tabular-nums">
          {currencyFormatter.format(row.original.amountPaid)}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Net paid',
        variant: 'range',
        unit: CURRENCY,
        align: 'end',
      },
    },
    {
      accessorKey: 'amountRefunded',
      size: 154,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Refunds" />
      ),
      cell: ({ row }) => (
        <div className="text-end tabular-nums">
          <div>{currencyFormatter.format(row.original.amountRefunded)}</div>
          {row.original.refundDue > 0 && (
            <div className="text-xs text-warning">
              Due: {currencyFormatter.format(row.original.refundDue)}
            </div>
          )}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Refunds',
        variant: 'range',
        unit: CURRENCY,
        align: 'end',
      },
    },
    {
      accessorKey: 'balanceDue',
      size: 116,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Balance" />
      ),
      cell: ({ row }) => (
        <div
          className={
            row.original.balanceDue > 0
              ? 'font-semibold text-warning text-end tabular-nums'
              : 'text-end tabular-nums text-muted-foreground'
          }
        >
          {currencyFormatter.format(row.original.balanceDue)}
        </div>
      ),
      enableSorting: false,
      enableColumnFilter: false,
      meta: { label: 'Balance', align: 'end' },
    },
    {
      accessorKey: 'totalPrice',
      size: 164,
      minSize: 150,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Transaction Total" />
      ),
      cell: ({ row }) => (
        <div
          className="text-end tabular-nums"
          title={`After credits: ${currencyFormatter.format(row.original.netTotal)}`}
        >
          <div className="font-medium">
            {currencyFormatter.format(row.getValue<number>('totalPrice'))}
          </div>
          {row.original.amountCredited > 0 && (
            <div className="text-xs text-muted-foreground">
              Credit: {currencyFormatter.format(row.original.amountCredited)}
            </div>
          )}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Transaction total',
        variant: 'range',
        range: [0, 2000],
        unit: CURRENCY,
      },
    },
    {
      accessorKey: 'salesAmount',
      size: 164,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Sales excl. VAT" />
      ),
      /** Show a placeholder for missing accounting data instead of implying zero sales. */
      cell: ({ row }) => (
        <div className="text-end tabular-nums">
          {row.original.salesAmount == null
            ? '—'
            : currencyFormatter.format(row.original.salesAmount)}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: false,
      meta: { label: 'Sales excl. VAT', align: 'end' },
    },
    {
      id: 'readinessStatus',
      accessorKey: 'readinessStatus',
      size: 140,
      header: 'Readiness',
      cell: ({ row }) => <ReadinessBadge {...row.original} />,
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Readiness',
        variant: 'multiSelect',
        options: [
          { label: 'In progress', value: 'in_progress' },
          { label: 'Partially ready', value: 'partially_ready' },
          { label: 'Ready', value: 'ready' },
          { label: 'Collected', value: 'collected' },
          { label: 'No garments', value: 'not_applicable' },
        ],
      },
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const invoice = row.original
        return (
          <RowActions
            groups={[
              {
                label: 'View & Edit',
                items: [
                  {
                    permission: { method: 'GET', path: '/invoices/:id' },
                    label: 'View Details',
                    icon: EyeIcon,
                    render: (
                      <Link
                        to="/invoices/$invoiceId"
                        params={{ invoiceId: invoice.id }}
                      />
                    ),
                  },
                  {
                    permission: { method: 'PUT', path: '/invoices/:id' },
                    label: 'Edit Invoice',
                    icon: PencilIcon,
                    // A repair invoice is repriced from its repair, and one
                    // with returns or refunds is settled; neither is rebuilt.
                    ...(invoice.kind === 'repair' ||
                    invoice.amountCredited > 0 ||
                    invoice.amountRefunded > 0
                      ? { disabled: true }
                      : {
                          render: (
                            <Link
                              to="/invoices/$invoiceId/edit"
                              params={{ invoiceId: invoice.id }}
                            />
                          ),
                        }),
                  },
                  viewCustomerAction(invoice.customers),
                ],
              },
              {
                label: 'Orders',
                items: [
                  {
                    permission: { method: 'GET', path: '/orders' },
                    label: 'Manage Orders',
                    icon: ListChecksIcon,
                    disabled: !row.getCanExpand(),
                    onClick: () => row.toggleExpanded(true),
                  },
                  {
                    // Marks every order still in production ready at once.
                    label: 'Mark Ready',
                    permission: { method: 'POST', path: '/invoices/:id/ready' },
                    icon: PackageCheckIcon,
                    disabled: !canMarkInvoiceReady(invoice.readinessStatus),
                    onClick: () => onAction('ready', invoice),
                  },
                  invoice.collectionMethod === 'pickup' && {
                    label: 'Notify Ready for Pickup',
                    permission: {
                      method: 'POST',
                      path: '/invoices/:id/notifications',
                    },
                    icon: BellRingIcon,
                    disabled: !canNotifyInvoiceReady(invoice),
                    onClick: () => onAction('notify', invoice),
                  },
                  {
                    // Always available: on a paid invoice this just collects
                    // the orders without taking money.
                    label: 'Mark Collected',
                    permission: {
                      method: 'POST',
                      path: '/invoices/:id/collect',
                    },
                    icon: CheckCheckIcon,
                    onClick: () => onAction('collect', invoice),
                  },
                ],
              },
              {
                label: 'Payment',
                items: [
                  {
                    // Money without collecting anything: an advance now, or
                    // the remainder after everything was already collected.
                    label: 'Record Payment',
                    permission: {
                      method: 'POST',
                      path: '/invoices/:id/payments',
                    },
                    icon: WalletIcon,
                    disabled: invoice.balanceDue <= 0,
                    onClick: () => onAction('payment', invoice),
                  },
                ],
              },
              {
                label: 'Print & Send',
                items: [
                  {
                    permission: {
                      method: 'GET',
                      path: '/invoices/:id/document',
                    },
                    label: 'Export PDF',
                    icon: FileDownIcon,
                    onClick: () => onAction('export', invoice),
                  },
                  {
                    permission: {
                      method: 'GET',
                      path: '/invoices/:id/document',
                    },
                    label: 'Print Invoice',
                    icon: PrinterIcon,
                    onClick: () => onAction('print', invoice),
                  },
                  {
                    permission: {
                      method: 'POST',
                      path: '/invoices/:id/notifications',
                    },
                    label: 'Send via WhatsApp',
                    icon: SendIcon,
                    onClick: () => onAction('send', invoice),
                  },
                ],
              },
              {
                label: 'Refunds & Returns',
                items: [
                  {
                    label: 'Refund Pending Credit',
                    permission: {
                      method: 'POST',
                      path: '/invoices/:id/refunds',
                    },
                    icon: BanknoteArrowDownIcon,
                    disabled: invoice.refundDue <= 0,
                    onClick: () => onAction('refund', invoice),
                  },
                  {
                    label: 'Return & Refund',
                    permission: {
                      method: 'POST',
                      path: '/invoices/:id/returns',
                    },
                    icon: Undo2Icon,
                    destructive: true,
                    onClick: () => onAction('return', invoice),
                  },
                ],
              },
            ]}
          />
        )
      },
    },
  ])
