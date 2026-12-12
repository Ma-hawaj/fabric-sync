import { flexRender } from '@tanstack/react-table'
import type { Row, Table as TanstackTable } from '@tanstack/react-table'
import { Fragment, useEffect, useRef, useState } from 'react'
import type * as React from 'react'

import { DataTablePagination } from '@/components/data-table/data-table-pagination'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { getColumnPinningStyle } from '@/lib/data-table'
import { cn } from '@/lib/utils'
import { TableAppearanceContext } from './table-appearance'
import type { TableDensity } from './table-appearance'

interface DataTableProps<TData> extends React.ComponentProps<'div'> {
  table: TanstackTable<TData>
  actionBar?: React.ReactNode
  renderExpandedRow?: (row: Row<TData>) => React.ReactNode
  isLoading?: boolean
  isFetching?: boolean
  /** What the body says with no rows; a page whose load failed says so. */
  emptyMessage?: React.ReactNode
}

export function DataTable<TData>({
  table,
  actionBar,
  renderExpandedRow,
  children,
  className,
  isLoading = false,
  isFetching = false,
  emptyMessage = 'No results.',
  ...props
}: DataTableProps<TData>) {
  const tableRef = useRef<HTMLTableElement>(null)
  const [density, setDensityState] = useState<TableDensity>(() => {
    try {
      return localStorage.getItem('fabric-sync:density') === 'comfortable'
        ? 'comfortable'
        : 'compact'
    } catch {
      return 'compact'
    }
  })
  const setDensity = (next: TableDensity) => {
    setDensityState(next)
    try {
      localStorage.setItem('fabric-sync:density', next)
    } catch {
      /* Optional browser preference. */
    }
  }
  const { pageIndex, pageSize } = table.getState().pagination
  useEffect(() => {
    const container = tableRef.current?.closest('[data-slot="table-container"]')
    if (container) container.scrollTop = 0
  }, [pageIndex, pageSize])

  return (
    <TableAppearanceContext.Provider value={{ density, setDensity }}>
      <div
        data-density={density}
        aria-busy={isLoading || isFetching}
        className={cn(
          'relative flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs',
          '[&>[data-slot=table-container]]:min-h-0 [&>[data-slot=table-container]]:flex-1 [&>[data-slot=table-container]]:overflow-auto [&>[data-slot=table-container]]:overscroll-contain',
          '[&_[data-slot=table-head]]:h-9 [&_[data-slot=table-head]]:bg-muted [&_[data-slot=table-head]]:px-2.5 [&_[data-slot=table-head]]:text-xs',
          '[&_[data-slot=table-cell]]:overflow-hidden [&_[data-slot=table-cell]]:px-2.5 [&_[data-slot=table-cell]]:text-ellipsis',
          density === 'comfortable'
            ? '[&_[data-slot=table-cell]]:h-12 [&_[data-slot=table-cell]]:py-2.5 [&_[data-slot=table-cell]]:text-sm'
            : '[&_[data-slot=table-cell]]:h-10 [&_[data-slot=table-cell]]:py-1 [&_[data-slot=table-cell]]:text-xs',
          '[&_[data-slot=table-row]]:[--table-row-background:var(--card)] [&_[data-pinned]]:bg-(--table-row-background)',
          '[&_[data-slot=table-header]>[data-slot=table-row]]:[--table-row-background:var(--muted)]',
          '[&_[data-slot=table-body]>[data-slot=table-row]]:bg-(--table-row-background) [&_[data-slot=table-body]>[data-slot=table-row]:nth-child(even)]:[--table-row-background:color-mix(in_srgb,var(--muted)_28%,var(--card))] [&_[data-slot=table-body]>[data-slot=table-row]:hover]:[--table-row-background:var(--muted)]!',
          renderExpandedRow && '[container-type:inline-size]',
          className,
        )}
        {...props}
      >
        {isFetching && !isLoading && (
          <div
            role="progressbar"
            aria-label="Updating records"
            className="pointer-events-none absolute inset-x-0 top-0 z-30 h-1 bg-primary/20"
          >
            <div className="h-full bg-primary motion-safe:animate-pulse" />
          </div>
        )}
        {children}
        <Table
          ref={tableRef}
          className="min-w-full table-fixed"
          style={{ width: table.getTotalSize() }}
          aria-label="Records"
        >
          <TableHeader className="sticky top-0 z-20">
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    colSpan={header.colSpan}
                    className={
                      header.column.columnDef.meta?.align === 'end'
                        ? 'text-end'
                        : undefined
                    }
                    style={{
                      ...getColumnPinningStyle({ column: header.column }),
                    }}
                    data-pinned={header.column.getIsPinned() || undefined}
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                    {header.column.getCanResize() && (
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`Resize ${header.column.columnDef.meta?.label ?? header.column.id} column`}
                        tabIndex={0}
                        onMouseDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        onDoubleClick={() => header.column.resetSize()}
                        onKeyDown={(event) => {
                          if (
                            event.key !== 'ArrowLeft' &&
                            event.key !== 'ArrowRight'
                          )
                            return
                          event.preventDefault()
                          table.setColumnSizing((previous) => ({
                            ...previous,
                            [header.column.id]: Math.max(
                              header.column.columnDef.minSize ?? 20,
                              Math.min(
                                header.column.columnDef.maxSize ??
                                  Number.MAX_SAFE_INTEGER,
                                header.column.getSize() +
                                  (event.key === 'ArrowRight' ? 10 : -10),
                              ),
                            ),
                          }))
                        }}
                        className="absolute inset-y-0 end-0 w-[5px] cursor-col-resize touch-none hover:bg-ring focus-visible:bg-ring"
                      />
                    )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 8 }, (_, index) => (
                <TableRow key={index}>
                  {table.getVisibleLeafColumns().map((column) => (
                    <TableCell key={column.id}>
                      <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : table.getRowModel().rows.length ? (
              table.getRowModel().rows.map((row) => (
                <Fragment key={row.id}>
                  <TableRow data-state={row.getIsSelected() && 'selected'}>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell
                        key={cell.id}
                        className={
                          cell.column.columnDef.meta?.align === 'end'
                            ? 'text-end'
                            : undefined
                        }
                        title={
                          typeof cell.getValue() === 'string'
                            ? cell.getValue<string>()
                            : undefined
                        }
                        data-pinned={cell.column.getIsPinned() || undefined}
                        style={{
                          ...getColumnPinningStyle({ column: cell.column }),
                        }}
                      >
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                  {row.getIsExpanded() && renderExpandedRow && (
                    <TableRow>
                      <TableCell
                        colSpan={row.getVisibleCells().length}
                        className="bg-muted/20"
                      >
                        {/* Keep details within the visible width as columns scroll. */}
                        <div className="sticky left-0 w-[calc(100cqw-1rem)] p-2">
                          {renderExpandedRow(row)}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={table.getAllColumns().length}
                  className="h-24 text-center"
                >
                  {emptyMessage}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <div className="shrink-0 border-t bg-background px-3 py-2">
          <DataTablePagination table={table} />
          {actionBar &&
            table.getFilteredSelectedRowModel().rows.length > 0 &&
            actionBar}
        </div>
      </div>
    </TableAppearanceContext.Provider>
  )
}
