import * as React from 'react'
import { parseAsStringLiteral, useQueryState } from 'nuqs'
import type { Table } from '@tanstack/react-table'

import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from '@/components/status-badge'
import type { StatusTone } from '@/components/status-badge'
import { useTableFilters } from '@/hooks/use-table-filters'
import { getSortingStateParser } from '@/lib/parsers'
import { JOIN_OPERATOR_KEY, SORT_KEY } from '@/lib/list-params'
import { cn } from '@/lib/utils'
import { useOrderPresetCounts } from '../hooks/use-order-preset-counts'
import {
  ORDER_PRESETS,
  matchPreset,
  presetFilters,
  presetSort,
  stagePresets,
} from '../lib/order-presets'
import { stageColor } from '../lib/stage-colors'
import type { OrderPreset, OrderPresetTone } from '../lib/order-presets'
import type { Order } from '../types/orders'

// A count only takes its preset's colour when there is something to act on.
const countTone: Record<OrderPresetTone, StatusTone> = {
  neutral: 'neutral',
  danger: 'danger',
  warning: 'warning',
  success: 'success',
}

function startOfToday() {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

interface CatalogStage {
  id: string
  name: string
  sortOrder: number
  isActive: boolean
}

/**
 * The preset chips above the orders table: the fixed presets on one row and,
 * beneath them, one "up to this stage" chip per active production stage.
 */
export function OrderQuickFilters({
  table,
  stages = [],
}: {
  table: Table<Order>
  /** The stage catalog, for the stage row. */
  stages?: CatalogStage[]
}) {
  const queryKeys = table.options.meta?.queryKeys
  const tableColumns = table.getAllColumns()
  const definitions = React.useMemo(
    () => tableColumns.map((column) => column.columnDef),
    [tableColumns],
  )
  const columnIds = React.useMemo(
    () => new Set(tableColumns.map((column) => column.id)),
    [tableColumns],
  )
  const { filters, setFilters } = useTableFilters(definitions, queryKeys)
  const [sorting, setSorting] = useQueryState(
    queryKeys?.sort ?? SORT_KEY,
    getSortingStateParser<Order>(columnIds),
  )
  const [join, setJoin] = useQueryState(
    queryKeys?.joinOperator ?? JOIN_OPERATOR_KEY,
    parseAsStringLiteral(['and', 'or']).withDefault('and'),
  )

  const byStage = React.useMemo(() => stagePresets(stages), [stages])
  const presets = React.useMemo(() => [...ORDER_PRESETS, ...byStage], [byStage])

  // Recomputed each render, so the date-based presets follow the calendar.
  const today = startOfToday()
  const todayKey = today.getTime()
  const counts = useOrderPresetCounts(presets, today)
  const match = React.useMemo(
    () =>
      matchPreset(filters, join, new Date(todayKey), presets, sorting ?? []),
    [filters, join, todayKey, presets, sorting],
  )
  const selected = match.kind === 'preset' ? match.preset.id : null
  const edited = match.kind === 'edited' ? match.preset.id : null

  // One history entry per chip click (the three keys flush as one URL
  // update), so Back goes from Urgent to the Overdue picked before it.
  function apply(preset: OrderPreset | null) {
    const push = { history: 'push' } as const
    void setJoin(null, push)
    if (!preset) {
      void setSorting(null, push)
      void setFilters([], push)
      return
    }
    void setSorting(presetSort(preset), push)
    void setFilters(presetFilters(preset, today), push)
  }

  function renderChip(preset: OrderPreset) {
    const count = counts[preset.id]
    const isSelected = selected === preset.id
    const isEdited = edited === preset.id
    return (
      <React.Fragment key={preset.id}>
        <Chip
          pressed={isSelected}
          edited={isEdited}
          muted={count === 0 && !isSelected}
          // Tighter on the end, where the count's pill sits.
          className={isEdited ? undefined : 'pe-1.5'}
          aria-label={
            isEdited
              ? `${preset.label}, edited`
              : count === undefined
                ? preset.label
                : `${preset.label}, ${count} ${count === 1 ? 'order' : 'orders'}`
          }
          // Clicking the selected chip again goes back to everything.
          onClick={() => apply(isSelected ? null : preset)}
        >
          {preset.stageName !== undefined && (
            <span
              aria-hidden="true"
              className={cn(
                'size-2 shrink-0 rounded-full',
                stageColor(preset.stageName, stages).dot,
              )}
            />
          )}
          {preset.label}
          {isEdited ? (
            <span className="font-normal text-muted-foreground">· edited</span>
          ) : count === undefined ? (
            <Skeleton aria-hidden="true" className="h-5 w-6 rounded-full" />
          ) : (
            <StatusBadge
              tone={count > 0 ? countTone[preset.tone] : 'neutral'}
              className="min-w-6 tabular-nums"
            >
              {count}
            </StatusBadge>
          )}
        </Chip>
        {isEdited && (
          <Button
            variant="link"
            size="xs"
            className="shrink-0 px-1"
            onClick={() => apply(preset)}
          >
            Reset
          </Button>
        )}
      </React.Fragment>
    )
  }

  const groups = [
    ORDER_PRESETS.filter((preset) => preset.group === 'production'),
    ORDER_PRESETS.filter((preset) => preset.group === 'front-desk'),
  ]
  const row =
    'flex items-center gap-2 overflow-x-auto [scrollbar-width:none] sm:flex-wrap sm:overflow-visible'

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b p-3">
      <div role="group" aria-label="Quick filters" className={row}>
        <Chip pressed={match.kind === 'all'} onClick={() => apply(null)}>
          All orders
        </Chip>
        {groups.map((group, index) => (
          <React.Fragment key={index}>
            <Separator orientation="vertical" className="mx-1 my-1.5" />
            {group.map(renderChip)}
          </React.Fragment>
        ))}
      </div>
      {byStage.length > 0 && (
        <div role="group" aria-labelledby={stageLabelId} className={row}>
          <span
            id={stageLabelId}
            className="shrink-0 pe-1 text-xs font-medium text-muted-foreground"
          >
            Up to stage
          </span>
          {byStage.map(renderChip)}
        </div>
      )}
    </div>
  )
}

const stageLabelId = 'order-quick-filters-stage-label'

/**
 * A preset chip: the house `Button`, rounded into a pill, with `aria-pressed`
 * carrying the selection. Selected is the primary button; the rest are outline.
 */
function Chip({
  pressed,
  edited = false,
  muted = false,
  className,
  ...props
}: React.ComponentProps<typeof Button> & {
  pressed: boolean
  edited?: boolean
  muted?: boolean
}) {
  return (
    <Button
      variant={pressed ? 'default' : 'outline'}
      size="lg"
      aria-pressed={pressed}
      className={cn(
        'gap-2 rounded-full px-3 text-sm',
        edited && 'border-dashed border-primary text-primary',
        muted && 'border-dashed text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}
