import { Link } from '@tanstack/react-router'
import { PencilIcon, PowerIcon } from 'lucide-react'
import { PermissionGuard } from '@/components/permission-guard'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import { Badge } from '@/components/ui/badge'
import { CURRENCY } from '@/lib/currency'
import { defineColumns } from '@/lib/define-columns'
import { packageContents } from '../types/package'
import type { Package } from '../types/package'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

export const getPackageColumns = (
  onToggleActive: (item: Package) => void,
  isToggling: boolean,
) =>
  defineColumns<Package>()([
    {
      accessorKey: 'name',
      size: 220,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Name" />
      ),
      cell: ({ row }) => (
        <PermissionGuard
          method="PATCH"
          path="/packages/:id"
          fallback={<span>{row.original.name}</span>}
        >
          <Link
            to="/packages/$packageId/edit"
            params={{ packageId: row.original.id }}
            className="font-medium text-info hover:underline"
          >
            {row.original.name}
          </Link>
        </PermissionGuard>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: { label: 'Name', placeholder: 'Filter name...', variant: 'text' },
    },
    {
      id: 'contents',
      size: 320,
      meta: { label: 'Contents' },
      header: 'Contents',
      cell: ({ row }) => <div>{packageContents(row.original)}</div>,
      enableSorting: false,
    },
    {
      accessorKey: 'price',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Price" />
      ),
      cell: ({ row }) => (
        <div className="font-medium">
          {currencyFormatter.format(row.original.price)}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Price',
        variant: 'range',
        range: [0, 2000],
        unit: CURRENCY,
      },
    },
    {
      id: 'status',
      accessorFn: (item) => [item.isActive ? 'Active' : 'Inactive'],
      size: 96,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Status" />
      ),
      cell: ({ row }) =>
        row.original.isActive ? (
          <Badge variant="secondary">Active</Badge>
        ) : (
          <Badge variant="outline" className="text-muted-foreground">
            Inactive
          </Badge>
        ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Status',
        placeholder: 'Filter status...',
        variant: 'multiSelect',
        options: [
          { label: 'Active', value: 'active' },
          { label: 'Inactive', value: 'inactive' },
        ],
      },
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => (
        <RowActions
          groups={[
            {
              label: 'View & Edit',
              items: [
                {
                  label: 'Edit Package',
                  permission: { method: 'PATCH', path: '/packages/:id' },
                  icon: PencilIcon,
                  render: (
                    <Link
                      to="/packages/$packageId/edit"
                      params={{ packageId: row.original.id }}
                    />
                  ),
                },
              ],
            },
            {
              label: 'Status',
              items: [
                {
                  label: row.original.isActive ? 'Deactivate' : 'Activate',
                  permission: { method: 'PATCH', path: '/packages/:id' },
                  icon: PowerIcon,
                  disabled: isToggling,
                  destructive: row.original.isActive,
                  onClick: () => onToggleActive(row.original),
                },
              ],
            },
          ]}
        />
      ),
    },
  ])
