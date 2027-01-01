import { defineColumns } from '@/lib/define-columns'
import { Link } from '@tanstack/react-router'
import {
  ArrowRightLeftIcon,
  BellRingIcon,
  ChevronDownIcon,
  HistoryIcon,
  ChevronRightIcon,
  EyeIcon,
  MinusIcon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import type { Location } from '@/features/locations/types/location'
import { rowFields } from '../lib/inventory-rows'
import type { InventoryRow, Material, MaterialGroup } from '../types/inventory'
import { familyPriceLabel } from './colour-price-fields'
import { LowStockBadge } from '@/features/stock/components/low-stock-badge'
import { stockHistorySearch } from '@/features/stock/lib/stock-history'

export interface InventoryRowHandlers {
  onViewStock: (material: Material) => void
  onReorderLevels: (material: Material) => void
  onEdit: (material: Material) => void
  onAddStock: (material: Material) => void
  onTransfer: (material: Material) => void
  onRemoveStock: (material: Material) => void
  onEditFamily: (family: MaterialGroup) => void
  onAddColour: (family: MaterialGroup) => void
}

/**
 * The inventory table is paged by fabric family: a family row carries the
 * family's price and summed stock and expands to its colours, which (like a
 * material outside any family) are ordinary material rows. Column ids match
 * the `/material-groups` list spec — `name` sorts by name but searches the
 * family's colour names and SKUs too.
 */
export const getInventoryColumns = (
  locations: Location[],
  handlers: InventoryRowHandlers,
) =>
  defineColumns<InventoryRow>()([
    {
      id: 'expand',
      size: 52,
      minSize: 52,
      meta: { label: 'Expand' },
      header: () => <span className="sr-only">Colours</span>,
      cell: ({ row }) =>
        row.getCanExpand() ? (
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={`${row.getIsExpanded() ? 'Hide' : 'Show'} colours of ${rowFields(row.original).name}`}
            aria-expanded={row.getIsExpanded()}
            onClick={row.getToggleExpandedHandler()}
          >
            {row.getIsExpanded() ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </Button>
        ) : null,
      enableSorting: false,
      enableHiding: false,
    },
    {
      id: 'name',
      accessorFn: (row) => rowFields(row).name,
      size: 240,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Name" />
      ),
      cell: ({ row }) => {
        const item = row.original
        if (item.kind === 'family')
          return (
            <button
              type="button"
              onClick={row.getToggleExpandedHandler()}
              className="flex items-baseline gap-2 text-start font-semibold"
            >
              {item.group.name}
              <span className="text-xs font-normal text-muted-foreground">
                {item.group.colourCount === 1
                  ? '1 colour'
                  : `${item.group.colourCount} colours`}
              </span>
            </button>
          )
        return (
          <button
            type="button"
            onClick={() => handlers.onViewStock(item.material)}
            className={
              row.depth > 0
                ? 'ps-4 font-medium text-info hover:underline'
                : 'font-medium text-info hover:underline'
            }
          >
            {item.material.name}
          </button>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Name',
        placeholder: 'Search family, colour or SKU...',
        variant: 'text',
      },
    },
    {
      id: 'sku',
      accessorFn: (row) => rowFields(row).sku,
      header: 'SKU',
      cell: ({ row }) => (
        <div className="font-mono text-muted-foreground">
          {rowFields(row.original).sku ??
            (row.original.kind === 'family' ? '' : '—')}
        </div>
      ),
      enableSorting: false,
    },
    {
      // Sorted by the normal price; shows all three tiers. A family colour
      // with its own price is flagged, since it no longer moves with the
      // family's price.
      id: 'normalPrice',
      accessorFn: (row) => rowFields(row).prices.normalPrice,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Price" />
      ),
      cell: ({ row }) => {
        const fields = rowFields(row.original)
        return (
          <div className="flex flex-wrap items-center gap-1 tabular-nums">
            <span className="whitespace-nowrap">
              {familyPriceLabel(fields.prices)}
            </span>
            {fields.priceOverridden && (
              <Badge variant="outline">Own price</Badge>
            )}
          </div>
        )
      },
      enableSorting: true,
      meta: { label: 'Price' },
    },
    {
      id: 'locations',
      accessorFn: (row) => rowFields(row).locations.map((l) => l.location),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Locations" />
      ),
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {rowFields(row.original).locations.map((l) => (
            <Badge key={l.locationId} variant="outline">
              {l.location}
            </Badge>
          ))}
        </div>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Locations',
        placeholder: 'Filter locations...',
        variant: 'multiSelect',
        // The filter matches against location names, so option values are
        // names rather than ids.
        options: locations.map((location) => ({
          label: location.name,
          value: location.name,
        })),
      },
    },
    {
      id: 'totalQuantity',
      accessorFn: (row) => rowFields(row).totalQuantity,
      meta: { label: 'Total Quantity' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Total Quantity" />
      ),
      cell: ({ row }) => {
        const fields = rowFields(row.original)
        return (
          <div className={row.original.kind === 'family' ? 'font-medium' : ''}>
            {fields.totalQuantity} {fields.unit ?? ''}
          </div>
        )
      },
      enableSorting: true,
    },
    {
      // Computed by the server from each colour's per-location reorder level,
      // so it filters and sorts across every page.
      id: 'lowStock',
      accessorFn: (row) => rowFields(row).lowStock,
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Stock Level" />
      ),
      cell: ({ row }) => {
        const fields = rowFields(row.original)
        return fields.lowStock ? (
          <LowStockBadge
            count={row.original.kind === 'family' ? fields.lowStockCount : 1}
          />
        ) : null
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: { label: 'Low stock', variant: 'boolean' },
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const item = row.original
        if (item.kind === 'family')
          return (
            <RowActions
              groups={[
                {
                  label: 'View & Edit',
                  items: [
                    {
                      label: 'Edit Family',
                      permission: {
                        method: 'PATCH',
                        path: '/material-families/:id',
                      },
                      icon: PencilIcon,
                      onClick: () => handlers.onEditFamily(item.group),
                    },
                    {
                      label: 'Add Colour',
                      permission: { method: 'POST', path: '/materials' },
                      icon: PaletteIcon,
                      onClick: () => handlers.onAddColour(item.group),
                    },
                  ],
                },
              ]}
            />
          )
        const { material } = item
        const empty = rowFields(item).totalQuantity <= 0
        return (
          <RowActions
            groups={[
              {
                label: 'View & Edit',
                items: [
                  {
                    label: 'View Stock',
                    icon: EyeIcon,
                    onClick: () => handlers.onViewStock(material),
                  },
                  {
                    label: 'Edit Material',
                    permission: { method: 'PATCH', path: '/materials/:id' },
                    icon: PencilIcon,
                    onClick: () => handlers.onEdit(material),
                  },
                ],
              },
              {
                label: 'Change Stock',
                items: [
                  {
                    label: 'Add Stock',
                    permission: {
                      method: 'POST',
                      path: '/materials/:id/stock',
                    },
                    icon: PlusIcon,
                    onClick: () => handlers.onAddStock(material),
                  },
                  {
                    label: 'Move Stock',
                    permission: {
                      method: 'POST',
                      path: '/materials/:id/stock/transfer',
                    },
                    icon: ArrowRightLeftIcon,
                    disabled: empty,
                    onClick: () => handlers.onTransfer(material),
                  },
                  {
                    // Takes stock off without deleting the material. Disabled when there is
                    // nothing to take: the backend would refuse every entry.
                    label: 'Remove Stock',
                    permission: {
                      method: 'POST',
                      path: '/materials/:id/stock/remove',
                    },
                    icon: MinusIcon,
                    disabled: empty,
                    onClick: () => handlers.onRemoveStock(material),
                  },
                ],
              },
              {
                label: 'Track Stock',
                items: [
                  {
                    label: 'Stock History',
                    permission: { method: 'GET', path: '/stock-movements' },
                    icon: HistoryIcon,
                    render: (
                      <Link
                        to="/stock-movements"
                        search={stockHistorySearch(material)}
                      />
                    ),
                  },
                  {
                    label: 'Reorder Levels',
                    permission: {
                      method: 'PUT',
                      path: '/materials/:id/reorder-levels',
                    },
                    icon: BellRingIcon,
                    onClick: () => handlers.onReorderLevels(material),
                  },
                ],
              },
            ]}
          />
        )
      },
    },
  ])
