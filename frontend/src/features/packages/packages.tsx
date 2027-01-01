import * as React from 'react'
import { Link } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/permission-guard'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { Button } from '@/components/ui/button'
import { useDataTable } from '@/hooks/use-data-table'
import { useListParams } from '@/hooks/use-list-params'
import { getPackageColumns } from './components/package-columns'
import { usePackages } from './hooks/use-packages'
import { useUpdatePackage } from './hooks/use-save-package'
import type { Package } from './types/package'

export function PackagesPage() {
  const updatePackage = useUpdatePackage()

  const toggleActive = React.useCallback(
    (item: Package) => {
      const pending = updatePackage.mutateAsync({
        id: item.id,
        isActive: !item.isActive,
      })
      toast.promise(pending, {
        loading: item.isActive
          ? `Deactivating ${item.name}...`
          : `Activating ${item.name}...`,
        success: (updated) =>
          updated.isActive
            ? `${updated.name} is on sale again.`
            : `${updated.name} was deactivated and can no longer be sold.`,
        error: 'Could not update this package. Please try again.',
      })
    },
    [updatePackage],
  )

  const columns = React.useMemo(
    () => getPackageColumns(toggleActive, updatePackage.isPending),
    [toggleActive, updatePackage.isPending],
  )

  const { searchParams } = useListParams({ columns })
  const {
    data: packages,
    pageCount,
    total,
    isLoading,
    isFetching,
  } = usePackages(searchParams)

  const { table } = useDataTable({
    data: packages,
    columns,
    getRowId: (row) => row.id,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    initialState: { columnPinning: { right: ['actions'] } },
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Packages{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {isLoading ? '…' : total.toLocaleString()} records
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Thobes and products sold together at one price.
          </p>
        </div>
        <PermissionGuard method="POST" path="/packages">
          <Button nativeButton={false} render={<Link to="/packages/new" />}>
            <PlusIcon className="h-4 w-4" />
            Add Package
          </Button>
        </PermissionGuard>
      </div>

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="name"
          quickFilter={{ columnId: 'status', allLabel: 'All statuses' }}
        />
      </DataTable>
    </div>
  )
}
