import * as React from 'react'
import { useState } from 'react'
import { PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { PermissionGuard } from '@/components/permission-guard'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import { useDataTable } from '@/hooks/use-data-table'
import { useListParams } from '@/hooks/use-list-params'
import { StartStocktakeDialog } from './components/start-stocktake-dialog'
import { getStocktakeColumns } from './components/stocktake-columns'
import { useStocktakes } from './hooks/use-stocktakes'

/**
 * Every stocktake, newest first. A location has at most one in progress at a
 * time; staff splitting a location count into the same draft.
 */
export function StocktakesPage() {
  const [starting, setStarting] = useState(false)
  // Unfiltered: a stocktake can sit at a since-retired location.
  const { data: locations } = useAllLocations()
  const columns = React.useMemo(
    () => getStocktakeColumns(locations),
    [locations],
  )
  const { searchParams } = useListParams({ columns })
  const {
    data: stocktakes,
    pageCount,
    total,
    isLoading,
    isFetching,
    isError,
    refetch,
  } = useStocktakes(searchParams)
  const { table } = useDataTable({
    data: stocktakes,
    columns,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    getRowId: (row) => row.id,
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Stocktakes{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {isLoading || isError ? '…' : total.toLocaleString()} records
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Count a location over as many days as it takes, then apply the
            counts in one go.
          </p>
        </div>
        <PermissionGuard method="POST" path="/stocktakes">
          <Button onClick={() => setStarting(true)}>
            <PlusIcon className="h-4 w-4" />
            Start Stocktake
          </Button>
        </PermissionGuard>
      </div>

      {/* A failed read would otherwise look exactly like no stocktakes. */}
      {isError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          <span>Could not load the stocktakes.</span>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      )}

      {/* The toolbar stays usable after a failed load (so filters can still
          be removed); only the body says the load failed. */}
      <DataTable
        isLoading={isLoading}
        isFetching={isFetching}
        table={table}
        emptyMessage={isError ? 'Could not load the stocktakes.' : undefined}
      >
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="location"
          quickFilter={{ columnId: 'status', allLabel: 'All statuses' }}
        />
      </DataTable>

      <StartStocktakeDialog open={starting} onOpenChange={setStarting} />
    </div>
  )
}
