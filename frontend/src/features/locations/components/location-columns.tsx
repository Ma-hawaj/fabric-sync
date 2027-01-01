import { PermissionGuard } from '@/components/permission-guard'
import { Link } from '@tanstack/react-router'
import {
  HistoryIcon,
  LayersIcon,
  MapPinIcon,
  MapPinOffIcon,
  PencilIcon,
  PowerIcon,
  ShirtIcon,
} from 'lucide-react'
import { defineColumns } from '@/lib/define-columns'
import { Badge } from '@/components/ui/badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { multiSelectParam } from '@/lib/list-params'
import { RowActions } from '@/components/data-table/row-actions'
import type { Location } from '../types/location'

export const RECEIVES_ORDERS_LABEL = 'Receives orders'
export const HOLDS_STOCK_LABEL = 'Holds stock'
export const PRODUCES_ORDERS_LABEL = 'Produces orders'

export function locationUses(location: Location): string[] {
  const uses: string[] = []
  if (location.receivesOrders) uses.push(RECEIVES_ORDERS_LABEL)
  if (location.holdsStock) uses.push(HOLDS_STOCK_LABEL)
  if (location.producesOrders) uses.push(PRODUCES_ORDERS_LABEL)
  return uses
}

export const getLocationColumns = (
  onToggleActive: (location: Location) => void,
  isToggling: boolean,
  /** The signed-in user's own default; `null` clears it. */
  defaultLocationId: string | null,
  onSetDefault: (location: Location | null) => void,
) =>
  defineColumns<Location>()([
    {
      accessorKey: 'name',
      size: 220,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Name" />
      ),
      cell: ({ row }) => (
        <PermissionGuard
          method="PATCH"
          path="/locations/:id"
          fallback={<span>{row.getValue('name')}</span>}
        >
          <Link
            to="/locations/$locationId/edit"
            params={{ locationId: row.original.id }}
            className="font-medium text-info hover:underline"
          >
            {row.getValue('name')}
          </Link>
        </PermissionGuard>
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
      id: 'uses',
      accessorFn: locationUses,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Used For" />
      ),
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {locationUses(row.original).map((use) => (
            <Badge key={use} variant="outline">
              {use}
            </Badge>
          ))}
        </div>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Used For',
        placeholder: 'Filter use...',
        variant: 'multiSelect',
        options: [
          { label: RECEIVES_ORDERS_LABEL, value: 'receivesOrders' },
          { label: HOLDS_STOCK_LABEL, value: 'holdsStock' },
          { label: PRODUCES_ORDERS_LABEL, value: 'producesOrders' },
        ],
      },
    },
    {
      id: 'status',
      accessorFn: (location) => [location.isActive ? 'Active' : 'Inactive'],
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
      cell: ({ row }) => {
        const location = row.original
        return (
          <RowActions
            groups={[
              {
                label: 'View & Edit',
                items: [
                  {
                    label: 'Edit Location',
                    permission: { method: 'PATCH', path: '/locations/:id' },
                    icon: PencilIcon,
                    render: (
                      <Link
                        to="/locations/$locationId/edit"
                        params={{ locationId: location.id }}
                      />
                    ),
                  },
                  location.receivesOrders && {
                    label: 'View Orders',
                    permission: { method: 'GET', path: '/orders' },
                    icon: ShirtIcon,
                    render: (
                      <Link
                        to="/orders"
                        search={{
                          receivingLocation: multiSelectParam(location.name),
                        }}
                      />
                    ),
                  },
                ],
              },
              {
                label: 'Track Stock',
                items: location.holdsStock
                  ? [
                      {
                        label: 'View Materials',
                        permission: { method: 'GET', path: '/material-groups' },
                        icon: LayersIcon,
                        render: (
                          <Link
                            to="/inventory"
                            search={{
                              locations: multiSelectParam(location.name),
                            }}
                          />
                        ),
                      },
                      {
                        label: 'Stock History',
                        permission: { method: 'GET', path: '/stock-movements' },
                        icon: HistoryIcon,
                        render: (
                          <Link
                            to="/stock-movements"
                            search={{
                              location: multiSelectParam(location.name),
                            }}
                          />
                        ),
                      },
                    ]
                  : [],
              },
              {
                label: 'Status',
                items: [
                  location.id === defaultLocationId
                    ? {
                        label: 'Clear My Default',
                        permission: { method: 'PUT', path: '/me/preferences' },
                        icon: MapPinOffIcon,
                        onClick: () => onSetDefault(null),
                      }
                    : {
                        label: 'Set as My Default',
                        permission: { method: 'PUT', path: '/me/preferences' },
                        icon: MapPinIcon,
                        disabled: !location.isActive,
                        onClick: () => onSetDefault(location),
                      },
                  {
                    label: location.isActive ? 'Deactivate' : 'Activate',
                    permission: { method: 'PATCH', path: '/locations/:id' },
                    icon: PowerIcon,
                    disabled: isToggling,
                    destructive: location.isActive,
                    onClick: () => onToggleActive(location),
                  },
                ],
              },
            ]}
          />
        )
      },
    },
  ])
