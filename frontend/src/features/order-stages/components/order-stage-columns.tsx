import { PermissionGuard } from '@/components/permission-guard'
import { Link } from '@tanstack/react-router'
import { PencilIcon, PowerIcon, ShirtIcon } from 'lucide-react'
import type { ColumnDef } from '@tanstack/react-table'
import { Badge } from '@/components/ui/badge'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import { stageOrdersSearch } from '../lib/stage-orders'
import type { OrderStage } from '../types/order-stage'

export const DELIVERIES_ONLY_LABEL = 'Deliveries only'
export const EVERY_ORDER_LABEL = 'Every order'

export function appliesToLabel(stage: OrderStage): string {
  return stage.requiresDelivery ? DELIVERIES_ONLY_LABEL : EVERY_ORDER_LABEL
}

// Shared by the "Applies to" and "Status" columns: both filter an array-valued
// cell against the multiSelect toolbar filter, which hands over a string[].
function matchesAnySelected(cellValue: string[], filterValue: unknown) {
  if (
    !filterValue ||
    (Array.isArray(filterValue) && filterValue.length === 0)
  ) {
    return true
  }
  return (filterValue as string[]).some((value) => cellValue.includes(value))
}

export const getOrderStageColumns = (
  onToggleActive: (stage: OrderStage) => void,
  isToggling: boolean,
): ColumnDef<OrderStage, any>[] => [
  {
    accessorKey: 'sortOrder',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Position" />
    ),
    cell: ({ row }) => (
      <div className="font-mono">{row.getValue('sortOrder')}</div>
    ),
    enableSorting: true,
    enableColumnFilter: false,
    meta: { label: 'Position', variant: 'number' },
  },
  {
    accessorKey: 'name',
    size: 220,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Stage" />
    ),
    cell: ({ row }) => (
      <PermissionGuard
        method="PATCH"
        path="/order-stages/:id"
        fallback={<span>{row.getValue('name')}</span>}
      >
        <Link
          to="/order-stages/$stageId/edit"
          params={{ stageId: row.original.id }}
          className="font-medium text-info hover:underline"
        >
          {row.getValue('name')}
        </Link>
      </PermissionGuard>
    ),
    enableSorting: true,
    enableColumnFilter: true,
    filterFn: (row, columnId, filterValue) => {
      const val = row.getValue<string>(columnId)
      return val.toLowerCase().includes(String(filterValue).toLowerCase())
    },
    meta: {
      label: 'Stage',
      placeholder: 'Filter stage...',
      variant: 'text',
    },
  },
  {
    id: 'appliesTo',
    accessorFn: (stage) => [appliesToLabel(stage)],
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Applies To" />
    ),
    cell: ({ row }) => (
      <Badge variant="outline">{appliesToLabel(row.original)}</Badge>
    ),
    enableSorting: false,
    enableColumnFilter: true,
    filterFn: (row, columnId, filterValue) =>
      matchesAnySelected(row.getValue<string[]>(columnId), filterValue),
    meta: {
      label: 'Applies To',
      placeholder: 'Filter...',
      variant: 'multiSelect',
      options: [
        { label: EVERY_ORDER_LABEL, value: EVERY_ORDER_LABEL },
        { label: DELIVERIES_ONLY_LABEL, value: DELIVERIES_ONLY_LABEL },
      ],
    },
  },
  {
    id: 'staff',
    header: 'Staff',
    size: 96,
    cell: ({ row }) => {
      const count = row.original.workerIds.length
      return count === 0 ? (
        <span className="text-muted-foreground">Nobody</span>
      ) : (
        <span>{count === 1 ? '1 person' : `${count} people`}</span>
      )
    },
    enableSorting: false,
    enableColumnFilter: false,
    meta: { label: 'Staff' },
  },
  {
    id: 'status',
    accessorFn: (stage) => [stage.isActive ? 'Active' : 'Retired'],
    size: 96,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Status" />
    ),
    cell: ({ row }) =>
      row.original.isActive ? (
        <Badge variant="secondary">Active</Badge>
      ) : (
        <Badge variant="outline" className="text-muted-foreground">
          Retired
        </Badge>
      ),
    enableSorting: false,
    enableColumnFilter: true,
    filterFn: (row, columnId, filterValue) =>
      matchesAnySelected(row.getValue<string[]>(columnId), filterValue),
    meta: {
      label: 'Status',
      placeholder: 'Filter status...',
      variant: 'multiSelect',
      options: [
        { label: 'Active', value: 'Active' },
        { label: 'Retired', value: 'Retired' },
      ],
    },
  },
  {
    id: 'actions',
    size: 72,
    meta: { label: 'Actions' },
    header: 'Actions',
    enablePinning: true,
    cell: ({ row, table }) => {
      const stage = row.original
      return (
        <RowActions
          groups={[
            {
              label: 'View & Edit',
              items: [
                {
                  label: 'Edit Stage',
                  permission: { method: 'PATCH', path: '/order-stages/:id' },
                  icon: PencilIcon,
                  render: (
                    <Link
                      to="/order-stages/$stageId/edit"
                      params={{ stageId: stage.id }}
                    />
                  ),
                },
                {
                  // The orders waiting at this stage.
                  label: 'View Orders',
                  permission: { method: 'GET', path: '/orders' },
                  icon: ShirtIcon,
                  render: (
                    <Link
                      to="/orders"
                      search={stageOrdersSearch(stage, table.options.data)}
                    />
                  ),
                },
              ],
            },
            {
              label: 'Status',
              items: [
                {
                  label: stage.isActive ? 'Retire' : 'Restore',
                  permission: { method: 'PATCH', path: '/order-stages/:id' },
                  icon: PowerIcon,
                  disabled: isToggling,
                  destructive: stage.isActive,
                  onClick: () => onToggleActive(stage),
                },
              ],
            },
          ]}
        />
      )
    },
  },
]
