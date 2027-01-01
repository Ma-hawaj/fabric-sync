import * as React from 'react'
import { useState } from 'react'
import { useDataTable } from '@/hooks/use-data-table'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { getOrderColumns } from './components/order-columns'
import { CollectOrderDialog } from './components/collect-order-dialog'
import { OrderManageDialog } from './components/order-manage-dialog'
import { OrderQuickFilters } from './components/order-quick-filters'
import { PrintQueueButton } from './components/sheet-status'
import { useAllInventory } from '@/features/inventory/hooks/use-inventory'
import { useOrderStages } from '@/features/order-stages/hooks/use-order-stages'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import {
  orderReceivingLocations,
  productionLocations as productionLocationOptions,
} from '@/features/locations/lib/location-filters'
import { MarkReadyDialog } from '@/features/notifications/readiness-controls'
import type { MarkReadyTarget } from '@/features/notifications/readiness-controls'
import { useListParams } from '@/hooks/use-list-params'
import { useOrders } from './hooks/use-orders'
import { useExportOrders } from './hooks/use-export-orders'
import { ORDER_EXPORT_COLUMNS } from './lib/order-export'
import { ExportColumnsDialog } from '@/components/export-columns-dialog'
import { COMPLETED, NOT_STARTED } from './lib/order-tracking'
import type { Order } from './types/orders'

export function OrdersPage() {
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [managedOrderId, setManagedOrderId] = useState<string | null>(null)
  const [readyTarget, setReadyTarget] = useState<MarkReadyTarget | null>(null)

  // The material and stage filters come from their own whole-list queries.
  // Deriving the options from the orders on screen would, under server-side
  // paging, offer only the ones the current page happens to mention. Location
  // filters work the same way: receiving branches and production (material
  // stock) locations come from the whole locations list, narrowed by
  // capability.
  const { data: materials } = useAllInventory()
  const { data: stages = [] } = useOrderStages()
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
    return getOrderColumns(
      names.map((name) => ({ label: name, value: name })),
      // The values the server's `current_stage` column takes.
      [
        { label: NOT_STARTED, value: NOT_STARTED },
        ...stages.map((stage) => ({ label: stage.name, value: stage.name })),
        { label: COMPLETED, value: COMPLETED },
        { label: 'Cancelled', value: 'Cancelled' },
        { label: 'Returned', value: 'Returned' },
      ],
      receiving,
      production,
      setSelectedOrder,
      (order) => setManagedOrderId(order.id),
      (order) =>
        setReadyTarget({
          id: order.id,
          invoiceId: order.invoiceId,
          scope: 'orders',
          collectionMethod: order.collectionMethod,
        }),
    )
  }, [materials, stages, locations])

  const { searchParams } = useListParams({ columns })
  const {
    data: orders,
    pageCount,
    total,
    isLoading,
    isFetching,
  } = useOrders(searchParams)
  const exportOrders = useExportOrders()

  const { table } = useDataTable({
    data: orders,
    columns,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    initialState: {
      columnVisibility: {
        search: false,
        customerMobile: false,
        invoiceDate: false,
        collectedAt: false,
        invoicePaymentStatus: false,
        paymentMethod: false,
        price: false,
        readyAt: false,
        isUrgent: false,
        hasActiveRepair: false,
      },
      columnPinning: { left: ['orderNumber'], right: ['actions'] },
    },
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      {/* Below xl the top bar's breadcrumb already names the page and the
          table footer counts the records, so the title gives its room to
          the table (kept for screen readers). */}
      <div className="contents xl:flex xl:items-start xl:justify-between xl:gap-3">
        <div className="sr-only xl:not-sr-only">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Orders{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {isLoading ? '…' : total.toLocaleString()} records
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Production, collection and payment status at a glance.
          </p>
        </div>
        <PrintQueueButton today={new Date()} />
      </div>

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <OrderQuickFilters table={table} stages={stages} />
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="search"
          actions={
            <ExportColumnsDialog
              name="orders"
              noun={{ one: 'order', other: 'orders' }}
              columns={ORDER_EXPORT_COLUMNS}
              tableColumns={table
                .getVisibleLeafColumns()
                .map((column) => column.id)}
              total={total}
              pending={exportOrders.isPending}
              onExport={(format, picked) =>
                exportOrders.mutateAsync({
                  searchParams,
                  format,
                  columns: picked,
                })
              }
            />
          }
        />
      </DataTable>

      <CollectOrderDialog
        order={selectedOrder}
        onOpenChange={(open) => !open && setSelectedOrder(null)}
      />
      <OrderManageDialog
        orderId={managedOrderId}
        onOpenChange={(open) => !open && setManagedOrderId(null)}
      />
      <MarkReadyDialog
        target={readyTarget}
        onClose={() => setReadyTarget(null)}
      />
    </div>
  )
}
