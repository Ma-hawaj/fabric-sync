import * as React from 'react'
import { useState } from 'react'
import { toast } from 'sonner'
import { PlusIcon } from 'lucide-react'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { useListParams } from '@/hooks/use-list-params'
import { useDataTable } from '@/hooks/use-data-table'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableToolbar } from '@/components/data-table/data-table-toolbar'
import { getRepairColumns } from './components/repair-columns'
import { OrderManageDialog } from './components/order-manage-dialog'
import { ReceiveRepairDialog } from './components/receive-repair-dialog'
import { CreateRepairDialog } from './components/create-repair-dialog'
import { useRepairs } from './hooks/use-repairs'
import { useUpdateRepair } from './hooks/use-update-repair'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { printInvoiceDocument } from '@/features/invoices/lib/print-invoice'
import { printRepairDocument } from './lib/print-repair'
import { repairStatusLabel } from './lib/order-tracking'
import type { RepairListItem, RepairStatus } from './types/orders'

export function RepairsPage() {
  const [createOpen, setCreateOpen] = useState(false)
  const [receiveRepair, setReceiveRepair] = useState<RepairListItem | null>(
    null,
  )

  const [notifyRepair, setNotifyRepair] = useState<RepairListItem | null>(null)
  const [managedOrderId, setManagedOrderId] = useState<string | null>(null)
  const updateRepair = useUpdateRepair()
  const { mutateAsync: updateRepairAsync } = updateRepair

  const setStatus = React.useCallback(
    async (repair: RepairListItem, status: RepairStatus) => {
      const pending = updateRepairAsync({
        orderId: repair.orderId,
        repairId: repair.id,
        status,
      })
      toast.promise(pending, {
        loading: 'Updating repair...',
        success: `Repair marked ${repairStatusLabel(status).toLowerCase()}.`,
        error: 'Could not update this repair. Please try again.',
      })
      try {
        await pending
      } catch {
        return
      }
      // A ready repair is announced like every other message: preview first.
      if (status === 'completed') setNotifyRepair(repair)
    },
    [updateRepairAsync],
  )

  const columns = React.useMemo(
    () =>
      getRepairColumns({
        onManageOrder: (repair) => setManagedOrderId(repair.orderId),
        onNotify: setNotifyRepair,
        onReceive: (repair) => setReceiveRepair(repair),
        onSetStatus: (repair, status) => void setStatus(repair, status),
        onPrintInvoice: (repair) => {
          toast.promise(printInvoiceDocument(repair.repairInvoiceId), {
            loading: 'Preparing the repair invoice...',
            success: 'Invoice ready — choose "Save as PDF" to download it.',
            error: 'Could not prepare this invoice. Please try again.',
          })
        },
        onPrintSlip: (repair) => {
          toast.promise(printRepairDocument(repair.orderId, repair.id), {
            loading: 'Preparing the repair slip...',
            success: 'Slip ready — choose "Save as PDF" to download it.',
            error: 'Could not prepare this slip. Please try again.',
          })
        },
      }),
    [setStatus],
  )

  const { searchParams } = useListParams({ columns })
  const {
    data: repairs,
    pageCount,
    total,
    isLoading,
    isFetching,
  } = useRepairs(searchParams)

  const { table } = useDataTable({
    data: repairs,
    columns,
    pageCount,
    rowCount: total,
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Repairs
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Every garment brought back for rework — collect ready repairs,
            record measurement fixes, and print each repair's invoice or
            workshop slip.
          </p>
        </div>
        <PermissionGuard method="POST" path="/repairs">
          <Button onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-4" />
            Create Repair
          </Button>
        </PermissionGuard>
      </div>

      <DataTable table={table} isLoading={isLoading} isFetching={isFetching}>
        <DataTableToolbar table={table} />
      </DataTable>

      <PermissionGuard method="POST" path="/repairs">
        {createOpen && <CreateRepairDialog onOpenChange={setCreateOpen} />}
      </PermissionGuard>
      <PermissionGuard method="POST" path="/invoices/:id/notifications">
        <NotificationDialog
          invoiceId={notifyRepair?.invoiceId ?? null}
          repairId={notifyRepair?.id}
          kind="invoice_ready"
          onClose={() => setNotifyRepair(null)}
        />
      </PermissionGuard>
      <OrderManageDialog
        orderId={managedOrderId}
        onOpenChange={(open) => !open && setManagedOrderId(null)}
      />
      <ReceiveRepairDialog
        repair={receiveRepair}
        onOpenChange={(open) => !open && setReceiveRepair(null)}
      />
    </div>
  )
}
