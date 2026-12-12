import * as React from 'react'
import { useState } from 'react'
import { useIsMutating } from '@tanstack/react-query'
import { useQueryState } from 'nuqs'
import { useTableFilters } from '@/hooks/use-table-filters'
import { JOIN_OPERATOR_KEY } from '@/lib/list-params'
import { Link } from '@tanstack/react-router'
import { CheckIcon, HistoryIcon, Trash2Icon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { PermissionGuard } from '@/components/permission-guard'
import { stocktakeHistorySearch } from '@/features/stock/lib/stock-history'
import { useDataTable } from '@/hooks/use-data-table'
import { useListParams } from '@/hooks/use-list-params'
import { CloseStocktakeDialog } from './components/close-stocktake-dialog'
import type { CountActions, UnsavedCount } from './components/count-cell'
import { getSheetColumns } from './components/sheet-columns'
import { useStocktake, useStocktakeSheet } from './hooks/use-stocktakes'
import {
  countMutationKey,
  useClearCount,
  useSaveCount,
} from './hooks/use-stocktake-mutations'
import type { CloseAction } from './hooks/use-stocktake-mutations'
import {
  STOCKTAKE_STATUS_LABELS,
  progressLabel,
  progressPercent,
} from './lib/stocktake-labels'
import type { Stocktake } from './types/stocktake'

/**
 * One stocktake's count sheet. The sheet is paged and filtered on the
 * server like any list, and each row's count saves on its own — there is no
 * sheet-wide form, so a keystroke re-renders one cell however many items the
 * location holds, and a refresh or a second counter loses nothing.
 */
export function StocktakeSheetPage({ stocktakeId }: { stocktakeId: string }) {
  const { data: stocktake, isError, refetch } = useStocktake(stocktakeId)
  const saveCount = useSaveCount(stocktakeId)
  const clearCount = useClearCount(stocktakeId)
  const [closing, setClosing] = useState<CloseAction | null>(null)
  // Counts whose save failed and that haven't been saved, discarded or
  // cleared since, with what was typed: confirming would leave them out, so
  // it waits for them, and a row that leaves the page (paging, filtering)
  // gets its typed value back when it returns.
  const [unsaved, setUnsaved] = useState<ReadonlyMap<string, UnsavedCount>>(
    () => new Map(),
  )
  const unsavedRef = React.useRef(unsaved)
  React.useEffect(() => {
    unsavedRef.current = unsaved
  }, [unsaved])
  const reportUnsaved = React.useCallback(
    (key: string, count: UnsavedCount | null) => {
      setUnsaved((previous) => {
        if (count === null && !previous.has(key)) return previous
        const next = new Map(previous)
        if (count === null) next.delete(key)
        else next.set(key, count)
        unsavedRef.current = next
        return next
      })
    },
    [],
  )
  const unsavedDraft = React.useCallback(
    (key: string) => unsavedRef.current.get(key)?.text,
    [],
  )
  const [, setJoinOperator] = useQueryState(JOIN_OPERATOR_KEY)

  // Stable across renders, so memoised cells don't re-render on every
  // mutation state change.
  const save = saveCount.mutateAsync
  const clear = clearCount.mutateAsync
  const actions = React.useMemo<CountActions>(
    () => ({
      save,
      clear: ({ itemKind, itemId }) => clear({ itemKind, itemId }),
      reportUnsaved,
      unsavedDraft,
    }),
    [save, clear, reportUnsaved, unsavedDraft],
  )
  const readOnly = stocktake ? stocktake.status !== 'open' : true
  const confirmed = stocktake?.status === 'confirmed'
  const columns = React.useMemo(
    () => getSheetColumns(actions, readOnly, confirmed),
    [actions, readOnly, confirmed],
  )

  const { searchParams } = useListParams({ columns })
  const { setFilters } = useTableFilters(columns)
  // "Review them" in the confirm dialog: a "Moved since count" rule added to
  // the table's own filters (replacing any earlier one), joined with "all
  // rules" so it narrows the sheet whatever else is filtered. Pagination
  // resets through `setFilters`.
  const reviewMoved = React.useCallback(() => {
    void setJoinOperator(null)
    void setFilters((previous) => [
      ...previous.filter((rule) => rule.id !== 'movedSinceCount'),
      {
        id: 'movedSinceCount',
        value: 'true',
        variant: 'boolean',
        operator: 'eq',
        filterId: 'review-moved',
      },
    ])
  }, [setFilters, setJoinOperator])
  const {
    data: rows,
    pageCount,
    total,
    isLoading,
    isFetching,
    isError: sheetFailed,
    refetch: refetchSheet,
  } = useStocktakeSheet(stocktakeId, searchParams)
  // Confirm waits for every count still on its way, so none is left behind.
  const saving = useIsMutating({ mutationKey: countMutationKey(stocktakeId) })

  const { table } = useDataTable({
    data: rows,
    columns,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    getRowId: (row) => `${row.itemKind}:${row.itemId}`,
  })

  if (isError)
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
      >
        <span>Could not load this stocktake.</span>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    )

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Stocktake{stocktake ? ` · ${stocktake.location}` : ''}
            {stocktake && (
              <Badge
                variant={stocktake.status === 'open' ? 'default' : 'secondary'}
                className="ms-2 align-middle"
              >
                {STOCKTAKE_STATUS_LABELS[stocktake.status]}
              </Badge>
            )}
          </h1>
          {stocktake && <StocktakeSummary stocktake={stocktake} />}
        </div>
        {stocktake?.status === 'open' && (
          <div className="flex gap-2">
            <PermissionGuard
              method="POST"
              path={`/stocktakes/${stocktakeId}/abandon`}
            >
              <Button variant="outline" onClick={() => setClosing('abandon')}>
                <Trash2Icon className="h-4 w-4" />
                Abandon
              </Button>
            </PermissionGuard>
            <PermissionGuard
              method="POST"
              path={`/stocktakes/${stocktakeId}/confirm`}
            >
              <Button
                onClick={() => setClosing('confirm')}
                disabled={
                  stocktake.countedItems === 0 || saving > 0 || unsaved.size > 0
                }
                title={
                  saving > 0
                    ? 'Waiting for counts to save…'
                    : unsaved.size > 0
                      ? 'A count did not save'
                      : undefined
                }
              >
                <CheckIcon className="h-4 w-4" />
                Confirm counts
              </Button>
            </PermissionGuard>
          </div>
        )}
        {stocktake?.status === 'confirmed' && (
          <Button
            variant="outline"
            nativeButton={false}
            render={
              <Link
                to="/stock-movements"
                search={stocktakeHistorySearch(stocktake.location)}
              />
            }
          >
            <HistoryIcon className="h-4 w-4" />
            Stock History
          </Button>
        )}
      </div>

      {stocktake && (
        <div className="space-y-1.5">
          <div
            role="progressbar"
            aria-label="Items counted"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent(stocktake)}
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${progressPercent(stocktake)}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {progressLabel(stocktake)}
            {stocktake.varianceItems > 0 &&
              ` · ${stocktake.varianceItems.toLocaleString()} with a variance`}
            {stocktake.adjustedLines !== null &&
              ` · ${stocktake.adjustedLines.toLocaleString()} adjusted at confirm`}
          </p>
        </div>
      )}

      {/* A failed read would otherwise look exactly like an empty sheet. */}
      {sheetFailed && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          <span>Could not load the items to count.</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetchSheet()}
          >
            Try again
          </Button>
        </div>
      )}

      {unsaved.size > 0 && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          {unsaved.size === 1
            ? 'A count did not save: '
            : `${unsaved.size.toLocaleString()} counts did not save: `}
          <span className="font-medium">
            {[...unsaved.values()]
              .map((count) => `${count.name} (${count.text})`)
              .join(', ')}
          </span>
          . Press Enter in the field to try again, or Esc to discard it. Confirm
          waits until then.
        </div>
      )}

      {/* The toolbar stays usable after a failed load (so filters can still
          be removed); only the body says the load failed. */}
      <DataTable
        isLoading={isLoading}
        isFetching={isFetching}
        table={table}
        emptyMessage={
          sheetFailed ? 'Could not load the items to count.' : undefined
        }
      >
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="name"
          quickFilter={{ columnId: 'countStatus', allLabel: 'All items' }}
        />
      </DataTable>

      {stocktake && (
        <CloseStocktakeDialog
          stocktake={stocktake}
          action={closing}
          onOpenChange={(open) => !open && setClosing(null)}
          onReviewMoved={reviewMoved}
        />
      )}
    </div>
  )
}

function StocktakeSummary({ stocktake }: { stocktake: Stocktake }) {
  const started = new Date(stocktake.startedAt).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
  const closed =
    stocktake.closedAt &&
    new Date(stocktake.closedAt).toLocaleString(undefined, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
  return (
    <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
      Started {started}
      {stocktake.startedByName && ` by ${stocktake.startedByName}`}
      {closed &&
        ` · ${STOCKTAKE_STATUS_LABELS[stocktake.status].toLowerCase()} ${closed}`}
      {closed && stocktake.closedByName && ` by ${stocktake.closedByName}`}
      {stocktake.note && ` · ${stocktake.note}`}
    </p>
  )
}
