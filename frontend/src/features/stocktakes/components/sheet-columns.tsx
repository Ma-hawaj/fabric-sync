import { Badge } from '@/components/ui/badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { defineColumns } from '@/lib/define-columns'
import { cn } from '@/lib/utils'
import { formatChange } from '@/features/stock/lib/stock-history'
import {
  COUNT_STATUS_LABELS,
  COUNT_STATUS_OPTIONS,
  formatQuantity,
} from '../lib/stocktake-labels'
import type { SheetRow } from '../types/stocktake'
import { CountCell } from './count-cell'
import type { CountActions } from './count-cell'

const STATUS_VARIANT = {
  uncounted: 'outline',
  match: 'secondary',
  over: 'default',
  short: 'destructive',
} as const

/**
 * Column ids match the `/stocktakes/:id/items` list spec. `readOnly` is set
 * once a stocktake is confirmed or abandoned; a confirmed sheet also shows
 * what confirm applied to each line.
 */
export const getSheetColumns = (
  actions: CountActions,
  readOnly: boolean,
  confirmed: boolean,
) =>
  defineColumns<SheetRow>()([
    {
      id: 'name',
      accessorKey: 'name',
      size: 240,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Item" />
      ),
      cell: ({ row }) => {
        const item = row.original
        const detail = [item.family, item.sku].filter(Boolean)
        return (
          <div className="leading-tight">
            <div className="font-medium">{item.name}</div>
            {detail.length > 0 && (
              <div className="text-xs text-muted-foreground">
                {detail.join(' · ')}
              </div>
            )}
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Item',
        placeholder: 'Search item, family or SKU...',
        variant: 'text',
      },
    },
    {
      id: 'itemKind',
      accessorKey: 'itemKind',
      size: 100,
      header: 'Kind',
      cell: ({ row }) => (
        <Badge variant="outline">
          {row.original.itemKind === 'material' ? 'Material' : 'Product'}
        </Badge>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Kind',
        placeholder: 'Filter kind...',
        variant: 'multiSelect',
        options: [
          { label: 'Material', value: 'material' },
          { label: 'Product', value: 'product' },
        ],
      },
    },
    {
      id: 'systemQuantity',
      accessorKey: 'systemQuantity',
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="In system" />
      ),
      cell: ({ row }) => (
        <div className="tabular-nums">
          {formatQuantity(row.original.systemQuantity)}{' '}
          <span className="text-xs text-muted-foreground">
            {row.original.unit ?? ''}
          </span>
        </div>
      ),
      enableSorting: true,
      meta: { label: 'In system' },
    },
    {
      id: 'countedQuantity',
      accessorKey: 'countedQuantity',
      size: 150,
      header: 'Counted',
      // The table keys the cell by row id (the item), so a refetch never
      // remounts it; the cell itself decides whether a new count replaces
      // the draft.
      cell: ({ row }) => (
        <CountCell row={row.original} actions={actions} readOnly={readOnly} />
      ),
      enableSorting: false,
      meta: { label: 'Counted' },
    },
    {
      id: 'variance',
      accessorKey: 'variance',
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Variance" />
      ),
      cell: ({ row }) => {
        const { variance, systemAtCount } = row.original
        if (variance === null)
          return <span className="text-muted-foreground">—</span>
        return (
          <div
            className={cn(
              'tabular-nums',
              variance > 0 && 'text-success',
              variance < 0 && 'text-destructive',
            )}
            title={
              systemAtCount === null
                ? undefined
                : `The system held ${formatQuantity(systemAtCount)} when this was counted.`
            }
          >
            {formatChange(variance)}
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: { label: 'Variance', variant: 'range' },
    },
    // What confirm does with each count: shown while counting, so staff see
    // it before confirming, and once confirmed as what was applied. Not on an
    // abandoned stocktake, which applied nothing.
    ...(!readOnly || confirmed
      ? [
          {
            id: 'movedSinceCount',
            accessorKey: 'movementsAfter',
            size: 130,
            header: 'Moved since count',
            cell: ({ row }: { row: { original: SheetRow } }) => {
              const { movementsAfter, unit } = row.original
              if (movementsAfter === null)
                return <span className="text-muted-foreground">—</span>
              if (!row.original.movedSinceCount)
                return <span className="text-muted-foreground">0</span>
              return (
                <div
                  className={cn(
                    'font-medium tabular-nums',
                    movementsAfter > 0 ? 'text-success' : 'text-destructive',
                  )}
                  title="Sold, received or moved at this location after it was counted. Confirm adds this to the count."
                >
                  {formatChange(movementsAfter)}{' '}
                  <span className="text-xs font-normal">{unit ?? ''}</span>
                </div>
              )
            },
            enableSorting: false,
            enableColumnFilter: true,
            meta: { label: 'Moved since count', variant: 'boolean' },
          } as const,
          {
            id: 'expectedQuantity',
            accessorKey: 'expectedQuantity',
            size: 110,
            header: confirmed ? 'Set to' : 'Will set to',
            cell: ({ row }: { row: { original: SheetRow } }) => {
              const { expectedQuantity, movedSinceCount } = row.original
              if (expectedQuantity === null)
                return <span className="text-muted-foreground">—</span>
              return (
                <div
                  className={cn(
                    'tabular-nums',
                    movedSinceCount && 'font-semibold',
                  )}
                  title={
                    movedSinceCount
                      ? 'The count plus what moved since it was taken.'
                      : 'The count: nothing moved since it was taken.'
                  }
                >
                  {formatQuantity(expectedQuantity)}
                </div>
              )
            },
            enableSorting: true,
            meta: { label: confirmed ? 'Set to' : 'Will set to' },
          } as const,
        ]
      : []),
    {
      id: 'countStatus',
      accessorKey: 'countStatus',
      size: 120,
      header: 'Status',
      cell: ({ row }) => (
        <Badge variant={STATUS_VARIANT[row.original.countStatus]}>
          {COUNT_STATUS_LABELS[row.original.countStatus]}
        </Badge>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Status',
        placeholder: 'Filter status...',
        variant: 'multiSelect',
        options: COUNT_STATUS_OPTIONS,
      },
    },
    {
      id: 'countedByName',
      accessorKey: 'countedByName',
      size: 150,
      header: 'Counted by',
      cell: ({ row }) => {
        const { countedByName, countedAt } = row.original
        if (!countedAt) return <span className="text-muted-foreground">—</span>
        const at = new Date(countedAt)
        return (
          <div className="leading-tight">
            <div>{countedByName ?? 'Staff'}</div>
            <div className="text-xs text-muted-foreground">
              {at.toLocaleDateString(undefined, {
                day: '2-digit',
                month: 'short',
              })}{' '}
              {at.toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </div>
          </div>
        )
      },
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Counted by',
        placeholder: 'Search staff...',
        variant: 'text',
      },
    },
    ...(confirmed
      ? [
          {
            id: 'adjustment',
            accessorKey: 'adjustment',
            size: 120,
            header: 'Applied',
            cell: ({ row }: { row: { original: SheetRow } }) => {
              const { adjustment } = row.original
              if (adjustment === null)
                return <span className="text-muted-foreground">—</span>
              return (
                <div className="tabular-nums">{formatChange(adjustment)}</div>
              )
            },
            enableSorting: false,
            meta: { label: 'Applied' },
          } as const,
        ]
      : []),
  ])
