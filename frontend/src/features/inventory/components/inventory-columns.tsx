import { defineColumns } from '@/lib/define-columns'
import {
  EyeIcon,
  PlusIcon,
  MinusIcon,
  PencilIcon,
  ArrowRightLeftIcon,
  PaletteIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import type { Location } from '@/features/locations/types/location'
import type { Material } from '../types/inventory'
import type { MaterialFamily } from '../types/material-family'
import { familyPriceLabel } from './colour-price-fields'

function totalQuantity(material: Material) {
  return material.locations.reduce((sum, l) => sum + l.quantity, 0)
}

export const getInventoryColumns = (
  onViewStock: (material: Material) => void,
  locations: Location[],
  onRemoveStock: (material: Material) => void,
  onEdit: (material: Material) => void,
  onTransfer: (material: Material) => void,
  onAddStock: (material: Material) => void,
  families: MaterialFamily[],
  onAddColour: (material: Material) => void,
) =>
  defineColumns<Material>()([
    {
      accessorKey: 'name',
      size: 220,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Name" />
      ),
      cell: ({ row }) => (
        <button
          type="button"
          onClick={() => onViewStock(row.original)}
          className="font-medium text-info hover:underline"
        >
          {row.getValue('name')}
        </button>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Name',
        placeholder: 'Filter name...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'sku',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="SKU" />
      ),
      cell: ({ row }) => (
        <div className="font-mono text-muted-foreground">
          {row.getValue('sku') ?? '—'}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'SKU',
        placeholder: 'Filter SKU...',
        variant: 'text',
      },
    },
    {
      // Fabric family shared by a fabric's colour variants — filtering here
      // (e.g. "Zabrjad") clusters every colour of one fabric together. The
      // options are declared from the families list, not the page on screen.
      accessorKey: 'family',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Family" />
      ),
      cell: ({ row }) => (
        <div className="text-muted-foreground">
          {row.getValue('family') ?? '—'}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Family',
        placeholder: 'Filter family...',
        variant: 'multiSelect',
        options: families.map((family) => ({
          label: family.name,
          value: family.name,
        })),
      },
    },
    {
      // Sorted by the normal price; shows all three tiers. A family colour
      // with its own price is flagged, since it no longer moves with the
      // family's price.
      accessorKey: 'normalPrice',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Price" />
      ),
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1 tabular-nums">
          <span className="whitespace-nowrap">
            {familyPriceLabel(row.original)}
          </span>
          {row.original.priceOverridden && (
            <Badge variant="outline">Own price</Badge>
          )}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: false,
      meta: { label: 'Price' },
    },
    {
      id: 'locations',
      accessorFn: (material) => material.locations.map((l) => l.location),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Locations" />
      ),
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {row.original.locations.map((l) => (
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
        // The filter matches against location names (see accessorFn above),
        // so option values are names rather than ids.
        options: locations.map((location) => ({
          label: location.name,
          value: location.name,
        })),
      },
    },
    {
      id: 'totalQuantity',
      accessorFn: totalQuantity,
      meta: { label: 'Total Quantity' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Total Quantity" />
      ),
      cell: ({ row }) => (
        <div>
          {row.getValue<number>('totalQuantity')} {row.original.unit}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => (
        <RowActions
          items={[
            {
              label: 'View Stock',
              icon: EyeIcon,
              onClick: () => onViewStock(row.original),
            },
            {
              label: 'Edit Material',
              permission: { method: 'PATCH', path: '/materials/:id' },
              icon: PencilIcon,
              onClick: () => onEdit(row.original),
            },
            {
              label: 'Add Stock',
              permission: { method: 'PATCH', path: '/materials/:id' },
              icon: PlusIcon,
              onClick: () => onAddStock(row.original),
            },
            // Only a family colour has a family to add a sibling to.
            ...(row.original.familyId
              ? [
                  {
                    label: 'Add Colour',
                    permission: { method: 'POST', path: '/materials' },
                    icon: PaletteIcon,
                    onClick: () => onAddColour(row.original),
                  },
                ]
              : []),
            {
              label: 'Move Stock',
              permission: { method: 'PATCH', path: '/materials/:id' },
              icon: ArrowRightLeftIcon,
              disabled: totalQuantity(row.original) <= 0,
              onClick: () => onTransfer(row.original),
            },
            {
              // Takes stock off without deleting the material. Disabled when
              // there is nothing to take — the backend would refuse every
              // entry.
              label: 'Remove Stock',
              permission: { method: 'PATCH', path: '/materials/:id' },
              icon: MinusIcon,
              disabled: totalQuantity(row.original) <= 0,
              onClick: () => onRemoveStock(row.original),
              separatorBefore: true,
            },
          ]}
        />
      ),
    },
  ])
