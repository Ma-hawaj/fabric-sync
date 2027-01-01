import { PermissionGuard } from '@/components/permission-guard'
import * as React from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowDownUpIcon, PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useDataTable } from '@/hooks/use-data-table'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableToolbar } from '@/components/data-table/data-table-toolbar'
import { getDesignOptionColumns } from './components/design-option-columns'
import { useDesignOptions } from './hooks/use-design-options'
import { useUpdateDesignOption } from './hooks/use-update-design-option'
import type { DesignOption } from './types/design-option'

export function DesignOptionsPage() {
  const { data: options = [], isLoading, isFetching } = useDesignOptions()
  const updateOption = useUpdateDesignOption()

  const toggleActive = React.useCallback(
    (option: DesignOption) => {
      const pending = updateOption.mutateAsync({
        id: option.id,
        isActive: !option.isActive,
      })
      toast.promise(pending, {
        loading: option.isActive
          ? `Retiring ${option.label}...`
          : `Restoring ${option.label}...`,
        success: (updated) =>
          updated.isActive
            ? `${updated.label} is back in its picker.`
            : `${updated.label} was retired and no longer appears in its picker.`,
        error: 'Could not update this option. Please try again.',
      })
    },
    [updateOption],
  )

  const setDefault = React.useCallback(
    (option: DesignOption) => {
      const pending = updateOption.mutateAsync({
        id: option.id,
        isDefault: true,
      })
      toast.promise(pending, {
        loading: `Setting ${option.label} as the default...`,
        success: () => `${option.label} is now preselected on new invoices.`,
        error: 'Could not update this option. Please try again.',
      })
    },
    [updateOption],
  )

  const columns = React.useMemo(
    () =>
      getDesignOptionColumns(toggleActive, setDefault, updateOption.isPending),
    [toggleActive, setDefault, updateOption.isPending],
  )

  const { table } = useDataTable({
    data: options,
    columns,
    getRowId: (row) => row.id,
    manualFiltering: false,
    manualSorting: false,
    manualPagination: false,
    initialState: { columnPinning: { right: ['actions'] } },
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Design Options
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            The illustrated choices inside each order design slot. Retiring an
            option takes it out of its picker without erasing the orders that
            already used it.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <PermissionGuard method="PUT" path="/design-options/order">
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link to="/design-options/arrange" />}
            >
              <ArrowDownUpIcon className="h-4 w-4" />
              Arrange
            </Button>
          </PermissionGuard>
          <PermissionGuard method="POST" path="/design-options">
            <Button
              nativeButton={false}
              render={<Link to="/design-options/new" />}
            >
              <PlusIcon className="h-4 w-4" />
              Add Option
            </Button>
          </PermissionGuard>
        </div>
      </div>

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <DataTableToolbar table={table} />
      </DataTable>
    </div>
  )
}
