import * as React from 'react'
import { parseAsStringLiteral, useQueryState } from 'nuqs'
import type { Table } from '@tanstack/react-table'

import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from '@/components/status-badge'
import type { StatusTone } from '@/components/status-badge'
import { usePresetCounts } from '@/hooks/use-preset-counts'
import { useTableFilters } from '@/hooks/use-table-filters'
import { getSortingStateParser } from '@/lib/parsers'
import { JOIN_OPERATOR_KEY, SORT_KEY } from '@/lib/list-params'
import { matchPreset, presetFilters, presetSort } from '@/lib/table-presets'
import type { PresetTone, TablePreset } from '@/lib/table-presets'
import { cn } from '@/lib/utils'

// A count only takes its preset's colour when there is something to act on.
const countTone: Record<PresetTone, StatusTone> = {
  neutral: 'neutral',
  danger: 'danger',
  warning: 'warning',
  success: 'success',
}

function startOfToday() {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

/** A labelled second row of chips, such as the Orders page's stages. */
export interface QuickFilterRow<TPreset extends TablePreset> {
  id: string
  label: string
  presets: TPreset[]
}

/**
 * Preset chips above a server-side table: an "All" chip, then the presets in
 * groups divided by a rule, then any labelled rows. Each chip shows how many
 * rows it would list. Picking a chip writes its filters and sort into the URL;
 * a preset changed since is shown as edited, with a Reset.
 */
export function DataTableQuickFilters<
  TData,
  TPreset extends TablePreset = TablePreset,
>({
  table,
  queryName,
  endpoint,
  allLabel,
  noun,
  groups,
  rows = [],
  chipDot,
}: {
  table: Table<TData>
  /** The list's query-key name, under which the counts are cached. */
  queryName: string
  /** The list endpoint the counts are read from, e.g. `/orders`. */
  endpoint: string
  allLabel: string
  /** What the counts count, for screen readers: "4 orders". */
  noun: { one: string; other: string }
  groups: TPreset[][]
  rows?: QuickFilterRow<TPreset>[]
  /** A class for a coloured dot before a chip's label, if it has one. */
  chipDot?: (preset: TPreset) => string | undefined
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
    getSortingStateParser<TData>(columnIds),
  )
  const [join, setJoin] = useQueryState(
    queryKeys?.joinOperator ?? JOIN_OPERATOR_KEY,
    parseAsStringLiteral(['and', 'or']).withDefault('and'),
  )

  const presets = React.useMemo(
    () => [...groups.flat(), ...rows.flatMap((row) => row.presets)],
    [groups, rows],
  )

  // Recomputed each render, so the date-based presets follow the calendar.
  const today = startOfToday()
  const todayKey = today.getTime()
  const counts = usePresetCounts({ queryName, endpoint, presets, today })
  const match = React.useMemo(
    () =>
      matchPreset(filters, join, new Date(todayKey), presets, sorting ?? []),
    [filters, join, todayKey, presets, sorting],
  )
  const selected = match.kind === 'preset' ? match.preset.id : null
  const edited = match.kind === 'edited' ? match.preset.id : null

  // One history entry per chip click (the three keys flush as one URL
  // update), so Back goes from Urgent to the Overdue picked before it.
  function apply(preset: TPreset | null) {
    const push = { history: 'push' } as const
    void setJoin(null, push)
    if (!preset) {
      void setSorting(null, push)
      void setFilters([], push)
      return
    }
    void setSorting(presetSort<TData>(preset), push)
    void setFilters(presetFilters<TData>(preset, today), push)
  }

  function renderChip(preset: TPreset) {
    const count = counts[preset.id]
    const isSelected = selected === preset.id
    const isEdited = edited === preset.id
    const dot = chipDot?.(preset)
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
                : `${preset.label}, ${count} ${count === 1 ? noun.one : noun.other}`
          }
          // Clicking the selected chip again goes back to everything.
          onClick={() => apply(isSelected ? null : preset)}
        >
          {dot !== undefined && (
            <span
              aria-hidden="true"
              className={cn('size-2 shrink-0 rounded-full', dot)}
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

  // Each row stays on one line and scrolls sideways until the screen is wide
  // enough for every chip: wrapped rows pushed the table most of the way down
  // a tablet's screen.
  const row =
    'flex items-center gap-2 overflow-x-auto [scrollbar-width:none] xl:flex-wrap xl:overflow-visible'

  // Keep the selected chip in sight when its row scrolls (a link that opens
  // the page on a preset, or Back to one).
  const barRef = React.useRef<HTMLDivElement>(null)
  const pressedId = match.kind === 'all' ? 'all' : (selected ?? edited)
  React.useEffect(() => {
    const chip = barRef.current?.querySelector<HTMLElement>(
      '[aria-pressed="true"], [data-edited="true"]',
    )
    // jsdom has no scrollIntoView.
    if (chip && 'scrollIntoView' in chip) {
      chip.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [pressedId])

  return (
    <div ref={barRef} className="flex shrink-0 flex-col gap-2 border-b p-3">
      <div role="group" aria-label="Quick filters" className={row}>
        <Chip pressed={match.kind === 'all'} onClick={() => apply(null)}>
          {allLabel}
        </Chip>
        {groups.map((group, index) => (
          <React.Fragment key={index}>
            <Separator orientation="vertical" className="mx-1 my-1.5" />
            {group.map(renderChip)}
          </React.Fragment>
        ))}
      </div>
      {rows
        .filter((extra) => extra.presets.length > 0)
        .map((extra) => {
          const labelId = `quick-filters-${extra.id}-label`
          return (
            <div
              key={extra.id}
              role="group"
              aria-labelledby={labelId}
              className={row}
            >
              <span
                id={labelId}
                className="shrink-0 pe-1 text-xs font-medium text-muted-foreground"
              >
                {extra.label}
              </span>
              {extra.presets.map(renderChip)}
            </div>
          )
        })}
    </div>
  )
}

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
      data-edited={edited || undefined}
      className={cn(
        'shrink-0 gap-2 rounded-full px-3 text-sm',
        edited && 'border-dashed border-primary text-primary',
        muted && 'border-dashed text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}
