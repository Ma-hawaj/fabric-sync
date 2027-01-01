import type { ColumnDef } from '@tanstack/react-table'
import { ListChecksIcon } from 'lucide-react'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import { Badge } from '@/components/ui/badge'
import type { OrderStage } from '@/features/order-stages/types/order-stage'
import { stagesForUser } from '../lib/user-stages'
import type { User } from '../types/user'
import { UserAvatar } from './user-avatar'

function NameBadges({ values }: { values: string[] }) {
  if (values.length === 0) {
    return <span className="text-muted-foreground">—</span>
  }
  return (
    <span className="flex flex-wrap gap-1">
      {values.map((value) => (
        <Badge key={value} variant="secondary">
          {value}
        </Badge>
      ))}
    </span>
  )
}

export const getUserColumns = (
  stages: OrderStage[],
  onEditStages: (user: User) => void,
): ColumnDef<User, any>[] => [
  {
    id: 'avatar',
    header: 'Avatar',
    cell: ({ row }) => <UserAvatar user={row.original} />,
  },
  {
    accessorKey: 'name',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Name" />
    ),
    enableSorting: true,
    enableColumnFilter: true,
    meta: {
      label: 'Name',
      placeholder: 'Filter users...',
      variant: 'text',
    },
  },
  {
    accessorKey: 'email',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Email" />
    ),
    cell: ({ row }) => row.original.email ?? '—',
  },
  {
    accessorKey: 'roles',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Roles" />
    ),
    cell: ({ row }) => <NameBadges values={row.original.roles} />,
  },
  {
    accessorKey: 'groups',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} label="Groups" />
    ),
    cell: ({ row }) => <NameBadges values={row.original.groups} />,
  },
  {
    id: 'stages',
    header: 'Stages',
    // The order assignee pickers offer a person only on these stages.
    cell: ({ row }) => (
      <NameBadges
        values={stagesForUser(stages, row.original.id).map(
          (stage) => stage.name,
        )}
      />
    ),
    meta: { label: 'Stages' },
  },
  {
    id: 'actions',
    size: 72,
    header: 'Actions',
    meta: { label: 'Actions' },
    enablePinning: true,
    cell: ({ row }) => (
      <RowActions
        groups={[
          {
            label: 'View & Edit',
            items: [
              {
                label: 'Edit Stages',
                permission: { method: 'PUT', path: '/users/:id/stages' },
                icon: ListChecksIcon,
                onClick: () => onEditStages(row.original),
              },
            ],
          },
        ]}
      />
    ),
  },
]
