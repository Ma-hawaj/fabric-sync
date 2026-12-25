import { Link } from '@tanstack/react-router'
import { ClipboardListIcon, HistoryIcon, ReceiptTextIcon } from 'lucide-react'
import { defineColumns } from '@/lib/define-columns'
import { Badge } from '@/components/ui/badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import type { Location } from '@/features/locations/types/location'
import { cn } from '@/lib/utils'
import { STOCK_REASON_OPTIONS, stockReasonLabel } from '../data/stock-reasons'
import { formatChange, stockHistorySearch } from '../lib/stock-history'
import type { StockMovement } from '../types/stock'

/** What a movement points back to, in the words staff use. */
export function sourceLabel(movement: StockMovement): string | null {
  if (movement.invoiceReference) return movement.invoiceReference
  if (movement.transferId) return 'Transfer'
  if (movement.stocktakeId) return 'Stocktake'
  return null
}

/**
 * Column ids match the `/stock-movements` list spec. `createdAt` filters and
 * sorts by calendar day; within a day the server keeps newest first.
 */
export const getMovementColumns = (locations: Location[]) =>
  defineColumns<StockMovement>()([
    {
      id: 'createdAt',
      accessorFn: (movement) => new Date(movement.createdAt),
      size: 150,
      meta: { label: 'Date', variant: 'dateRange' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Date" />
      ),
      cell: ({ row }) => {
        const value = row.getValue<Date>('createdAt')
        return (
          <div className="leading-tight">
            <div>
              {value.toLocaleDateString(undefined, {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              })}
            </div>
            <div className="text-xs text-muted-foreground">
              {value.toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </div>
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
    },
    {
      id: 'itemName',
      accessorKey: 'itemName',
      size: 220,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Item" />
      ),
      cell: ({ row }) => {
        const movement = row.original
        const detail = [movement.family, movement.sku].filter(Boolean)
        return (
          <div className="leading-tight">
            <div className="font-medium">{movement.itemName}</div>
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
      id: 'location',
      accessorKey: 'location',
      size: 140,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Location" />
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Location',
        placeholder: 'Filter locations...',
        variant: 'multiSelect',
        // Matched against the location's name, so a since-retired location
        // stays filterable.
        options: locations.map((location) => ({
          label: location.name,
          value: location.name,
        })),
      },
    },
    {
      id: 'reason',
      accessorKey: 'reason',
      size: 140,
      header: 'Reason',
      cell: ({ row }) => (
        <Badge variant="secondary">
          {stockReasonLabel(row.original.reason)}
        </Badge>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Reason',
        placeholder: 'Filter reasons...',
        variant: 'multiSelect',
        options: STOCK_REASON_OPTIONS,
      },
    },
    {
      id: 'quantityChange',
      accessorKey: 'quantityChange',
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Change" />
      ),
      cell: ({ row }) => {
        const { quantityChange, unit } = row.original
        return (
          <div
            className={cn(
              'font-medium tabular-nums',
              quantityChange > 0 ? 'text-success' : 'text-destructive',
            )}
          >
            {formatChange(quantityChange)} {unit ?? ''}
          </div>
        )
      },
      enableSorting: true,
      meta: { label: 'Change' },
    },
    {
      id: 'balance',
      accessorKey: 'balance',
      size: 100,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Balance" />
      ),
      cell: ({ row }) => (
        <div className="tabular-nums">
          {row.original.balance.toLocaleString('en-US', {
            maximumFractionDigits: 2,
          })}
        </div>
      ),
      enableSorting: true,
      meta: { label: 'Balance' },
    },
    {
      id: 'invoiceReference',
      accessorFn: sourceLabel,
      size: 120,
      header: 'Source',
      cell: ({ row }) => {
        const label = sourceLabel(row.original)
        const { stocktakeId } = row.original
        // A stocktake movement links back to the sheet that wrote it.
        if (stocktakeId && !row.original.invoiceReference)
          return (
            <Link
              to="/stocktakes/$stocktakeId"
              params={{ stocktakeId }}
              className="hover:underline"
            >
              {label}
            </Link>
          )
        return label ? (
          <span
            className={
              row.original.invoiceReference ? 'font-mono text-xs' : undefined
            }
          >
            {label}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )
      },
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Invoice',
        placeholder: 'Search invoice number...',
        variant: 'text',
      },
    },
    {
      id: 'actorName',
      accessorKey: 'actorName',
      size: 140,
      header: 'By',
      cell: ({ row }) =>
        row.original.actorName ?? (
          <span className="text-muted-foreground">
            {row.original.actorId ? 'Staff' : 'System'}
          </span>
        ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: { label: 'By', placeholder: 'Search staff...', variant: 'text' },
    },
    {
      id: 'note',
      accessorKey: 'note',
      size: 200,
      header: 'Note',
      cell: ({ row }) => (
        <div
          className="max-w-56 truncate text-muted-foreground"
          title={row.original.note ?? undefined}
        >
          {row.original.note ?? ''}
        </div>
      ),
      enableSorting: false,
      meta: { label: 'Note' },
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const movement = row.original
        return (
          <RowActions
            groups={[
              {
                label: 'View',
                items: [
                  {
                    label: 'Item History',
                    permission: { method: 'GET', path: '/stock-movements' },
                    icon: HistoryIcon,
                    render: (
                      <Link
                        to="/stock-movements"
                        search={stockHistorySearch({
                          id: movement.itemId,
                          name: movement.itemName,
                        })}
                      />
                    ),
                  },
                  movement.invoiceId !== null && {
                    label: 'View Invoice',
                    permission: { method: 'GET', path: '/invoices/:id' },
                    icon: ReceiptTextIcon,
                    render: (
                      <Link
                        to="/invoices/$invoiceId"
                        params={{ invoiceId: movement.invoiceId }}
                      />
                    ),
                  },
                  movement.stocktakeId !== null && {
                    label: 'View Stocktake',
                    permission: { method: 'GET', path: '/stocktakes/:id' },
                    icon: ClipboardListIcon,
                    render: (
                      <Link
                        to="/stocktakes/$stocktakeId"
                        params={{ stocktakeId: movement.stocktakeId }}
                      />
                    ),
                  },
                ],
              },
            ]}
          />
        )
      },
    },
  ])
