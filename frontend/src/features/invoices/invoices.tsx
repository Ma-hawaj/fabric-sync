import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { MarkReadyDialog } from '@/features/notifications/readiness-controls'
import { InvoiceAdjustmentDialog } from '@/features/returns/components/order-resolution-actions'
import * as React from 'react'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useDataTable } from '@/hooks/use-data-table'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { DataTableQuickFilters } from '@/components/data-table/data-table-quick-filters'
import { getInvoiceColumns } from './components/invoice-columns'
import type { InvoiceAction } from './components/invoice-columns'
import { InvoiceOrderBreakdown } from './components/invoice-order-breakdown'
import { CollectInvoiceDialog } from './components/collect-invoice-dialog'
import { RecordPaymentDialog } from './components/record-payment-dialog'
import {
  OrderActionDialogs,
  useOrderActions,
} from '@/features/orders/components/order-action-dialogs'
import { useListParams } from '@/hooks/use-list-params'
import { useInvoices } from './hooks/use-invoices'
import { useExportInvoices } from './hooks/use-export-invoices'
import { INVOICE_EXPORT_COLUMNS } from './lib/invoice-export'
import { ExportColumnsDialog } from '@/components/export-columns-dialog'
import { useMaterials } from './hooks/use-materials'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import {
  orderReceivingLocations,
  productionLocations as productionLocationOptions,
} from '@/features/locations/lib/location-filters'
import { downloadInvoicePdf, printInvoiceDocument } from './lib/print-invoice'
import { INVOICE_PRESETS } from './lib/invoice-presets'
import type { Invoice } from './types/invoices'

/** List invoices with merchandise-sales totals, transaction totals, and till actions. */
export function InvoicesPage() {
  // The dialog a row's menu opened, on the invoice it was opened from.
  const [open, setOpen] = useState<{
    action: Exclude<InvoiceAction, 'export' | 'print'>
    invoice: Invoice
  } | null>(null)
  const orderActions = useOrderActions()

  const onAction = React.useCallback(
    (action: InvoiceAction, invoice: Invoice) => {
      if (action === 'export') {
        toast.promise(downloadInvoicePdf(invoice.id), {
          loading: 'Preparing the invoice...',
          success: 'Invoice PDF downloaded.',
          error: 'Could not prepare this invoice. Please try again.',
        })
      } else if (action === 'print') {
        toast.promise(printInvoiceDocument(invoice.id), {
          loading: 'Preparing the invoice...',
          success: 'Print dialog opened.',
          error: 'Could not prepare this invoice. Please try again.',
        })
      } else setOpen({ action, invoice })
    },
    [],
  )
  const close = () => setOpen(null)
  const invoiceFor = (action: InvoiceAction) =>
    open?.action === action ? open.invoice : null
  const readyInvoice = invoiceFor('ready')

  // The materials filter offers every material, from its own query. Deriving
  // the options from the invoices on screen would, under server-side paging,
  // offer only the ones the current page happens to mention. Location filters
  // work the same way: receiving branches and production (material stock)
  // locations come from the whole locations list, narrowed by capability.
  const { data: materials } = useMaterials()
  const { data: locations = [] } = useAllLocations()
  const columns = React.useMemo(() => {
    const names = [
      ...new Set([
        'Customer material',
        ...materials.map((material) => material.name),
      ]),
    ].sort()
    const receiving = orderReceivingLocations(locations).map((location) => ({
      label: location.name,
      value: location.name,
    }))
    const production = productionLocationOptions(locations).map((location) => ({
      label: location.name,
      value: location.name,
    }))
    return getInvoiceColumns(
      names.map((name) => ({ label: name, value: name })),
      receiving,
      production,
      onAction,
    )
  }, [materials, locations, onAction])

  const { searchParams } = useListParams({ columns })
  const {
    data: invoices,
    pageCount,
    total,
    isLoading,
    isFetching,
  } = useInvoices(searchParams)
  const exportInvoices = useExportInvoices()

  const { table } = useDataTable({
    data: invoices,
    columns,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    getRowId: (invoice) => invoice.id,
    getRowCanExpand: (row) => row.original.orderCount > 0,
    manualExpanding: true,
    initialState: {
      columnVisibility: {
        search: false,
        customerMobile: false,
        materials: false,
        productionLocations: false,
        lastCollectedAt: false,
        paymentMethod: false,
      },
      columnPinning: { left: ['invoiceNumber'], right: ['actions'] },
      columnOrder: [
        'expand',
        'invoiceNumber',
        'customerNumber',
        'customerName',
        'date',
        'targetDate',
        'itemCount',
        'paymentStatus',
        'amountPaid',
        'amountRefunded',
        'balanceDue',
        'totalPrice',
        'salesAmount',
        'readinessStatus',
        'collected',
        'receivingLocation',
        'actions',
      ],
    },
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-3 xl:gap-5 [&>:first-child]:shrink-0"
    >
      {/* Smaller below xl, so a tablet keeps its height for the table. */}
      <div className="flex items-center justify-between gap-4 xl:items-start">
        <h1 className="text-xl font-semibold leading-tight tracking-tight xl:text-2xl">
          Invoices{' '}
          <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
            {isLoading ? '…' : total.toLocaleString()} records
          </span>
        </h1>
        <Button nativeButton={false} render={<Link to="/invoices/new" />}>
          <PlusIcon className="h-4 w-4" />
          New Invoice
        </Button>
      </div>

      <DataTable
        isLoading={isLoading}
        isFetching={isFetching}
        table={table}
        renderExpandedRow={(row) => (
          <InvoiceOrderBreakdown
            invoiceId={row.original.id}
            onOrderAction={orderActions.onAction}
          />
        )}
      >
        <DataTableQuickFilters
          table={table}
          queryName="invoices"
          endpoint="/invoices"
          allLabel="All invoices"
          noun={{ one: 'invoice', other: 'invoices' }}
          groups={invoicePresetGroups}
        />
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="search"
          actions={
            <ExportColumnsDialog
              name="invoices"
              noun={{ one: 'invoice', other: 'invoices' }}
              columns={INVOICE_EXPORT_COLUMNS}
              tableColumns={table
                .getVisibleLeafColumns()
                .map((column) => column.id)}
              total={total}
              pending={exportInvoices.isPending}
              onExport={(format, picked) =>
                exportInvoices.mutateAsync({
                  searchParams,
                  format,
                  columns: picked,
                })
              }
            />
          }
        />
      </DataTable>

      <OrderActionDialogs
        open={orderActions.open}
        onClose={orderActions.onClose}
      />
      <MarkReadyDialog
        target={
          readyInvoice && {
            id: readyInvoice.id,
            invoiceId: readyInvoice.id,
            scope: 'invoices',
            collectionMethod: readyInvoice.collectionMethod,
          }
        }
        onClose={close}
      />
      <NotificationDialog
        invoiceId={(invoiceFor('send') ?? invoiceFor('notify'))?.id ?? null}
        kind={open?.action === 'notify' ? 'invoice_ready' : 'manual_resend'}
        onClose={close}
      />
      <CollectInvoiceDialog
        invoice={invoiceFor('collect')}
        onOpenChange={(isOpen) => !isOpen && close()}
      />
      <RecordPaymentDialog
        invoice={invoiceFor('payment')}
        onOpenChange={(isOpen) => !isOpen && close()}
      />
      {(open?.action === 'return' || open?.action === 'refund') && (
        <InvoiceAdjustmentDialog
          key={`${open.invoice.id}:${open.action}`}
          invoiceId={open.invoice.id}
          action={open.action}
          onClose={close}
        />
      )}
    </div>
  )
}

const invoicePresetGroups = [INVOICE_PRESETS]
