import { DataTable } from '#/components/data-table/data-table'
import { DataTableToolbar } from '#/components/data-table/data-table-toolbar'
import { getUserColumns } from '#/features/users/components/user-columns'
import { UserStagesDialog } from '#/features/users/components/user-stages-dialog'
import { useUsers } from '#/features/users/hooks/use-users'
import type { User } from '#/features/users/types/user'
import { useOrderStages } from '#/features/order-stages/hooks/use-order-stages'
import { useDataTable } from '#/hooks/use-data-table'
import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useState } from 'react'

export const Route = createFileRoute('/_authenticated/users')({
  component: Users,
  staticData: {
    title: 'Users',
  },
})

function Users() {
  const { data: users = [], isLoading, isFetching } = useUsers()
  const { data: stages = [] } = useOrderStages()
  const [editing, setEditing] = useState<User | null>(null)
  const columns = useMemo(() => getUserColumns(stages, setEditing), [stages])

  const { table } = useDataTable({
    data: users,
    columns,
    manualFiltering: false,
    manualSorting: false,
    manualPagination: false,
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div>
        <h1 className="text-2xl font-semibold leading-tight tracking-tight">
          Users
        </h1>
        <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
          View all users, and choose which production stages each person can be
          assigned to.
        </p>
      </div>

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <DataTableToolbar table={table} />
      </DataTable>

      {editing && (
        <UserStagesDialog
          user={editing}
          stages={stages}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
