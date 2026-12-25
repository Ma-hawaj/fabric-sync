import { Link } from '@tanstack/react-router'
import {
  CheckIcon,
  ClipboardListIcon,
  EyeIcon,
  HistoryIcon,
  XIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import { stocktakeHistorySearch } from '@/features/stock/lib/stock-history'
import type { Location } from '@/features/locations/types/location'
import { defineColumns } from '@/lib/define-columns'
import {
  STOCKTAKE_STATUS_LABELS,
  STOCKTAKE_STATUS_OPTIONS,
  progressLabel,
  progressPercent,
} from '../lib/stocktake-labels'
import type { CloseAction } from '../hooks/use-stocktake-mutations'
import type { Stocktake } from '../types/stocktake'

function formatWhen(value: string) {
  return new Date(value).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Column ids match the `/stocktakes` list spec. */
export const getStocktakeColumns = (
  locations: Location[],
  onCloseStocktake: (stocktake: Stocktake, action: CloseAction) => void,
) =>
  defineColumns<Stocktake>()([
    {
      id: 'location',
      accessorKey: 'location',
      size: 180,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Location" />
      ),
      cell: ({ row }) => (
        <Link
          to="/stocktakes/$stocktakeId"
          params={{ stocktakeId: row.original.id }}
          className="font-medium hover:underline"
        >
          {row.original.location}
        </Link>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Location',
        placeholder: 'Filter locations...',
        variant: 'multiSelect',
        // Matched on the name, so a since-retired location stays filterable.
        options: locations.map((location) => ({
          label: location.name,
          value: location.name,
        })),
      },
    },
    {
      id: 'status',
      accessorKey: 'status',
      size: 130,
      header: 'Status',
      cell: ({ row }) => (
        <Badge
          variant={row.original.status === 'open' ? 'default' : 'secondary'}
        >
          {STOCKTAKE_STATUS_LABELS[row.original.status]}
        </Badge>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Status',
        placeholder: 'Filter status...',
        variant: 'multiSelect',
        options: STOCKTAKE_STATUS_OPTIONS,
      },
    },
    {
      id: 'startedAt',
      accessorFn: (stocktake) => new Date(stocktake.startedAt),
      size: 190,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Started" />
      ),
      cell: ({ row }) => (
        <div className="leading-tight">
          <div>{formatWhen(row.original.startedAt)}</div>
          {row.original.startedByName && (
            <div className="text-xs text-muted-foreground">
              {row.original.startedByName}
            </div>
          )}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: { label: 'Started', variant: 'dateRange' },
    },
    {
      id: 'countedItems',
      accessorKey: 'countedItems',
      size: 200,
      header: 'Progress',
      cell: ({ row }) => (
        <div className="space-y-1">
          <div className="h-1.5 w-32 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary"
              style={{ width: `${progressPercent(row.original)}%` }}
            />
          </div>
          <div className="text-xs text-muted-foreground tabular-nums">
            {progressLabel(row.original)}
          </div>
        </div>
      ),
      enableSorting: false,
      meta: { label: 'Progress' },
    },
    {
      id: 'closedAt',
      accessorKey: 'closedAt',
      size: 190,
      header: 'Closed',
      cell: ({ row }) =>
        row.original.closedAt ? (
          <div className="leading-tight">
            <div>{formatWhen(row.original.closedAt)}</div>
            {row.original.closedByName && (
              <div className="text-xs text-muted-foreground">
                {row.original.closedByName}
              </div>
            )}
          </div>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
      enableSorting: false,
      meta: { label: 'Closed' },
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const stocktake = row.original
        const open = stocktake.status === 'open'
        return (
          <RowActions
            groups={[
              {
                label: 'View & Edit',
                items: [
                  {
                    label: open ? 'Count Items' : 'View Count Sheet',
                    permission: { method: 'GET', path: '/stocktakes/:id' },
                    icon: open ? ClipboardListIcon : EyeIcon,
                    render: (
                      <Link
                        to="/stocktakes/$stocktakeId"
                        params={{ stocktakeId: stocktake.id }}
                      />
                    ),
                  },
                  stocktake.status === 'confirmed' && {
                    label: 'Stock History',
                    permission: { method: 'GET', path: '/stock-movements' },
                    icon: HistoryIcon,
                    render: (
                      <Link
                        to="/stock-movements"
                        search={stocktakeHistorySearch(stocktake.location)}
                      />
                    ),
                  },
                ],
              },
              {
                label: 'Status',
                items: open
                  ? [
                      {
                        label: 'Confirm Counts',
                        permission: {
                          method: 'POST',
                          path: '/stocktakes/:id/confirm',
                        },
                        icon: CheckIcon,
                        // An empty draft can't be confirmed.
                        disabled: stocktake.countedItems === 0,
                        onClick: () => onCloseStocktake(stocktake, 'confirm'),
                      },
                      {
                        label: 'Abandon',
                        permission: {
                          method: 'POST',
                          path: '/stocktakes/:id/abandon',
                        },
                        icon: XIcon,
                        destructive: true,
                        onClick: () => onCloseStocktake(stocktake, 'abandon'),
                      },
                    ]
                  : [],
              },
            ]}
          />
        )
      },
    },
  ])
