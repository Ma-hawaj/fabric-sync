import type { Column, ColumnDef } from '@tanstack/react-table'
import { dataTableConfig } from '@/config/data-table'
import type {
  ExtendedColumnFilter,
  FilterOperator,
  FilterVariant,
} from '@/types/data-table'

/**
 * The id a column ends up with on a real `Column` instance. TanStack derives it
 * from `accessorKey` (dots become underscores) or a string `header` when the
 * def carries no explicit `id`, and never writes the result back onto the def —
 * so code that only has the raw `ColumnDef`s must re-derive it the same way or
 * every such column reads as id-less.
 */
export function getColumnDefId<TData>(
  column: ColumnDef<TData>,
): string | undefined {
  if (column.id) return column.id
  if (typeof column.accessorKey === 'string') {
    return column.accessorKey.replaceAll('.', '_')
  }
  if (typeof column.header === 'string') return column.header
  return undefined
}

export function getColumnPinningStyle<TData>({
  column,
  withBorder = false,
}: {
  column: Column<TData>
  withBorder?: boolean
}): React.CSSProperties {
  const isPinned = column.getIsPinned()
  const isLastLeftPinnedColumn =
    isPinned === 'left' && column.getIsLastColumn('left')
  const isFirstRightPinnedColumn =
    isPinned === 'right' && column.getIsFirstColumn('right')

  return {
    boxShadow: withBorder
      ? isLastLeftPinnedColumn
        ? '-4px 0 4px -4px var(--border) inset'
        : isFirstRightPinnedColumn
          ? '4px 0 4px -4px var(--border) inset'
          : undefined
      : undefined,
    left: isPinned === 'left' ? `${column.getStart('left')}px` : undefined,
    right: isPinned === 'right' ? `${column.getAfter('right')}px` : undefined,
    position: isPinned ? 'sticky' : 'relative',
    width: column.getSize(),
    zIndex: isPinned ? 1 : undefined,
  }
}

export function getFilterOperators(filterVariant: FilterVariant) {
  const operatorMap: Record<
    FilterVariant,
    { label: string; value: FilterOperator }[]
  > = {
    text: dataTableConfig.textOperators,
    number: dataTableConfig.numericOperators,
    range: dataTableConfig.numericOperators,
    date: dataTableConfig.dateOperators,
    dateRange: dataTableConfig.dateOperators,
    boolean: dataTableConfig.booleanOperators,
    select: dataTableConfig.selectOperators,
    multiSelect: dataTableConfig.multiSelectOperators,
  }

  return operatorMap[filterVariant]
}

/** A variant's operators, narrowed to the ones a column allows. */
export function getColumnFilterOperators(
  filterVariant: FilterVariant,
  allowed?: readonly FilterOperator[],
) {
  const operators = getFilterOperators(filterVariant)
  return allowed
    ? operators.filter((operator) => allowed.includes(operator.value))
    : operators
}

export function getDefaultFilterOperator(filterVariant: FilterVariant) {
  const operators = getFilterOperators(filterVariant)

  return operators[0]?.value ?? (filterVariant === 'text' ? 'iLike' : 'eq')
}

/** Match the API's scalar, list, and two-bound value shapes on operator changes. */
export function getFilterValueForOperator(
  value: string | string[],
  operator: FilterOperator,
): string | string[] {
  if (operator === 'isEmpty' || operator === 'isNotEmpty') return ''
  if (operator === 'isBetween') {
    // A blank upper bound is open-ended; retain the existing value as the lower bound.
    return Array.isArray(value) ? [value[0] ?? '', value[1] ?? ''] : [value, '']
  }
  if (operator === 'inArray' || operator === 'notInArray') {
    return Array.isArray(value) ? value : value ? [value] : []
  }
  return Array.isArray(value)
    ? (value.find((entry) => entry !== '') ?? '')
    : value
}

export function getValidFilters<TData>(
  filters: ExtendedColumnFilter<TData>[],
): ExtendedColumnFilter<TData>[] {
  return filters.filter(
    (filter) =>
      filter.operator === 'isEmpty' ||
      filter.operator === 'isNotEmpty' ||
      (Array.isArray(filter.value)
        ? filter.value.some((value) => value !== '')
        : filter.value !== ''),
  )
}
