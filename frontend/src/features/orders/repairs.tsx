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
import { ReceiveRepairDialog } from './components/receive-repair-dialog'
import { CreateRepairDialog } from './components/create-repair-dialog'
import { useRepairs } from './hooks/use-repairs'
import { printInvoiceDocument } from '@/features/invoices/lib/print-invoice'
import { printRepairDocument } from './lib/print-repair'
import type { RepairListItem } from './types/orders'

export function RepairsPage() {
  const [createOpen, setCreateOpen] = useState(false)
  const [receiveRepair, setReceiveRepair] = useState<RepairListItem | null>(
    null,
  )

  const columns = React.useMemo(
    () =>
      getRepairColumns(
        (repair) => setReceiveRepair(repair),
        (repair) => {
          toast.promise(printInvoiceDocument(repair.repairInvoiceId), {
            loading: 'Preparing the repair invoice...',
            success: 'Invoice ready — choose "Save as PDF" to download it.',
            error: 'Could not prepare this invoice. Please try again.',
          })
        },
        (repair) => {
          toast.promise(printRepairDocument(repair.orderId, repair.id), {
            loading: 'Preparing the repair slip...',
            success: 'Slip ready — choose "Save as PDF" to download it.',
            error: 'Could not prepare this slip. Please try again.',
          })
        },
      ),
    [],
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
        <PermissionGuard method="POST" path="/orders/:id/repairs">
          <Button onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-4" />
            Create Repair
          </Button>
        </PermissionGuard>
      </div>

      <DataTable table={table} isLoading={isLoading} isFetching={isFetching}>
        <DataTableToolbar table={table} />
      </DataTable>

      <PermissionGuard method="POST" path="/orders/:id/repairs">
        {createOpen && <CreateRepairDialog onOpenChange={setCreateOpen} />}
      </PermissionGuard>
      <ReceiveRepairDialog
        repair={receiveRepair}
        onOpenChange={(open) => !open && setReceiveRepair(null)}
      />
    </div>
  )
}
