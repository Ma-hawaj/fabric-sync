import * as React from 'react'
import { XIcon } from 'lucide-react'
import { parseAsString, useQueryStates } from 'nuqs'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import { useDataTable } from '@/hooks/use-data-table'
import { useListParams } from '@/hooks/use-list-params'
import { getMovementColumns } from './components/movement-columns'
import { useStockMovements } from './hooks/use-stock-movements'
import { ITEM_KEY, ITEM_NAME_KEY, withItemScope } from './lib/stock-history'

/**
 * The stock ledger: every change to a material or product quantity, newest
 * first. Reached from the sidebar for everything, or from an inventory or
 * product row's "Stock History" action for one item — that item arrives as
 * its own URL key and shows as a banner rather than a filter rule.
 */
export function StockMovementsPage() {
  // Unfiltered: a movement can sit at a since-retired location.
  const { data: locations } = useAllLocations()
  const columns = React.useMemo(
    () => getMovementColumns(locations),
    [locations],
  )
  const [item, setItem] = useQueryStates({
    [ITEM_KEY]: parseAsString,
    [ITEM_NAME_KEY]: parseAsString,
  })
  const itemId = item[ITEM_KEY]

  const { searchParams } = useListParams({ columns })
  const request = React.useMemo(
    () => withItemScope(searchParams, itemId),
    [searchParams, itemId],
  )
  const {
    data: movements,
    pageCount,
    total,
    isLoading,
    isFetching,
    isError,
    refetch,
  } = useStockMovements(request)

  const { table } = useDataTable({
    data: movements,
    columns,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    getRowId: (row) => row.id,
    initialState: { columnPinning: { right: ['actions'] } },
  })

  const itemName = item[ITEM_NAME_KEY] ?? movements.at(0)?.itemName

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Stock History{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {isLoading || isError ? '…' : total.toLocaleString()} movements
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Every receipt, sale, return and transfer, with who made it.
          </p>
        </div>
      </div>

      {itemId && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm"
        >
          <span>
            Showing the history of{' '}
            <span className="font-medium">{itemName ?? 'one item'}</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void setItem({ [ITEM_KEY]: null, [ITEM_NAME_KEY]: null })
            }
          >
            <XIcon className="h-4 w-4" />
            Show all items
          </Button>
        </div>
      )}

      {/* A failed read would otherwise look exactly like an empty ledger. */}
      {isError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          <span>Could not load the stock history.</span>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      )}

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="itemName"
        />
      </DataTable>
    </div>
  )
}
