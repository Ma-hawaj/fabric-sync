import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { MarkReadyDialog } from '@/features/notifications/readiness-controls'
import type { MarkReadyTarget } from '@/features/notifications/readiness-controls'
import * as React from 'react'
import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useDataTable } from '@/hooks/use-data-table'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { DataTableQuickFilters } from '@/components/data-table/data-table-quick-filters'
import { getInvoiceColumns } from './components/invoice-columns'
import { InvoiceOrderBreakdown } from './components/invoice-order-breakdown'
import { CollectInvoiceDialog } from './components/collect-invoice-dialog'
import { RecordPaymentDialog } from './components/record-payment-dialog'
import { OrderManageDialog } from '@/features/orders/components/order-manage-dialog'
import { CollectOrderDialog } from '@/features/orders/components/collect-order-dialog'
import type { Order } from '@/features/orders/types/orders'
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
import { downloadInvoicePdf } from './lib/print-invoice'
import { INVOICE_PRESETS } from './lib/invoice-presets'
import type { Invoice } from './types/invoices'

/** List invoices with merchandise-sales totals, transaction totals, and till actions. */
export function InvoicesPage() {
  const [collectInvoice, setCollectInvoice] = useState<Invoice | null>(null)
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null)
  const [orderAction, setOrderAction] = useState<
    | { kind: 'manage'; orderId: string }
    | { kind: 'collect'; order: Order }
    | null
  >(null)
  const navigate = useNavigate()
  const [resendId, setResendId] = useState<string | null>(null)
  const [readyTarget, setReadyTarget] = useState<MarkReadyTarget | null>(null)

  const exportPdf = React.useCallback((invoice: Invoice) => {
    toast.promise(downloadInvoicePdf(invoice.id), {
      loading: 'Preparing the invoice...',
      success: 'Invoice PDF downloaded.',
      error: 'Could not prepare this invoice. Please try again.',
    })
  }, [])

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
      setCollectInvoice,
      (invoice) =>
        void navigate({
          to: '/invoices/$invoiceId',
          params: { invoiceId: invoice.id },
        }),
      exportPdf,
      (invoice) =>
        void navigate({
          to: '/invoices/$invoiceId/edit',
          params: { invoiceId: invoice.id },
        }),
      setPaymentInvoice,
      (invoice) => setResendId(invoice.id),
      (invoice) =>
        setReadyTarget({
          id: invoice.id,
          invoiceId: invoice.id,
          scope: 'invoices',
          collectionMethod: invoice.collectionMethod,
        }),
    )
  }, [materials, locations, exportPdf, navigate])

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
            onManageOrder={(order) =>
              setOrderAction({ kind: 'manage', orderId: order.id })
            }
            onCollectOrder={(order) =>
              setOrderAction({ kind: 'collect', order })
            }
            onMarkOrderReady={(order) =>
              setReadyTarget({
                id: order.id,
                invoiceId: order.invoiceId,
                scope: 'orders',
                collectionMethod: order.collectionMethod,
              })
            }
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

      {orderAction?.kind === 'manage' && (
        <OrderManageDialog
          orderId={orderAction.orderId}
          onOpenChange={(open) => !open && setOrderAction(null)}
        />
      )}
      {orderAction?.kind === 'collect' && (
        <CollectOrderDialog
          order={orderAction.order}
          onOpenChange={(open) => !open && setOrderAction(null)}
        />
      )}
      <MarkReadyDialog
        target={readyTarget}
        onClose={() => setReadyTarget(null)}
      />
      <NotificationDialog
        invoiceId={resendId}
        kind="manual_resend"
        onClose={() => setResendId(null)}
      />
      <CollectInvoiceDialog
        invoice={collectInvoice}
        onOpenChange={(open) => !open && setCollectInvoice(null)}
      />
      <RecordPaymentDialog
        invoice={paymentInvoice}
        onOpenChange={(open) => !open && setPaymentInvoice(null)}
      />
    </div>
  )
}

const invoicePresetGroups = [INVOICE_PRESETS]
