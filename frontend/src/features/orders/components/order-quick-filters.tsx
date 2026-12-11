import * as React from 'react'
import { parseAsStringLiteral, useQueryState } from 'nuqs'
import type { Table } from '@tanstack/react-table'

import { Button } from '@/components/ui/button'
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
} from '../lib/order-presets'
import type { OrderPreset, OrderPresetTone } from '../lib/order-presets'
import type { Order } from '../types/orders'

const countTone: Record<OrderPresetTone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  danger: 'bg-destructive text-white',
  warning: 'bg-warning/15 text-warning',
  success: 'bg-success/15 text-success',
}

function startOfToday() {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

/** The row of preset chips above the orders table. */
export function OrderQuickFilters({ table }: { table: Table<Order> }) {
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
  const [, setSorting] = useQueryState(
    queryKeys?.sort ?? SORT_KEY,
    getSortingStateParser<Order>(columnIds),
  )
  const [join, setJoin] = useQueryState(
    queryKeys?.joinOperator ?? JOIN_OPERATOR_KEY,
    parseAsStringLiteral(['and', 'or']).withDefault('and'),
  )

  // Recomputed each render, so the date-based presets follow the calendar.
  const today = startOfToday()
  const todayKey = today.getTime()
  const counts = useOrderPresetCounts(today)
  const match = React.useMemo(
    () => matchPreset(filters, join, new Date(todayKey)),
    [filters, join, todayKey],
  )
  const selected = match.kind === 'preset' ? match.preset.id : null
  const edited = match.kind === 'edited' ? match.preset.id : null

  function apply(preset: OrderPreset | null) {
    void setJoin(null)
    if (!preset) {
      void setSorting(null)
      void setFilters([])
      return
    }
    void setSorting(presetSort(preset))
    void setFilters(presetFilters(preset, today))
  }

  const groups = [
    ORDER_PRESETS.filter((preset) => preset.group === 'production'),
    ORDER_PRESETS.filter((preset) => preset.group === 'front-desk'),
  ]

  return (
    <div
      role="group"
      aria-label="Quick filters"
      className="flex shrink-0 items-center gap-2 overflow-x-auto border-b p-3 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible"
    >
      <Chip
        pressed={match.kind === 'all'}
        className="pe-3"
        onClick={() => apply(null)}
      >
        All orders
      </Chip>
      {groups.map((presets, index) => (
        <React.Fragment key={index}>
          <span
            aria-hidden="true"
            className="mx-1 h-5 w-px shrink-0 bg-border"
          />
          {presets.map((preset) => {
            const count = counts[preset.id]
            const isSelected = selected === preset.id
            const isEdited = edited === preset.id
            return (
              <React.Fragment key={preset.id}>
                <Chip
                  pressed={isSelected}
                  edited={isEdited}
                  muted={count === 0 && !isSelected}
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
                  {preset.label}
                  {isEdited ? (
                    <span className="font-normal text-muted-foreground">
                      · edited
                    </span>
                  ) : count === undefined ? (
                    <span
                      aria-hidden="true"
                      className="size-5 animate-pulse rounded-full bg-muted"
                    />
                  ) : (
                    <span
                      className={cn(
                        'min-w-5 rounded-full px-1.5 text-xs leading-5 font-semibold tabular-nums',
                        isSelected
                          ? count > 0 && preset.tone === 'danger'
                            ? countTone.danger
                            : 'bg-primary-foreground/20 text-primary-foreground'
                          : count > 0
                            ? countTone[preset.tone]
                            : 'text-muted-foreground',
                      )}
                    >
                      {count}
                    </span>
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
          })}
        </React.Fragment>
      ))}
    </div>
  )
}

function Chip({
  pressed,
  edited = false,
  muted = false,
  className,
  ...props
}: React.ComponentProps<'button'> & {
  pressed: boolean
  edited?: boolean
  muted?: boolean
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-2 rounded-full border bg-card ps-3 pe-1.5 text-sm font-medium whitespace-nowrap transition-colors outline-none',
        'hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/30',
        pressed &&
          'border-primary bg-primary text-primary-foreground hover:bg-primary/90',
        edited && 'border-dashed border-primary pe-3 text-primary',
        muted && 'border-dashed text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}
