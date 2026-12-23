import { serializeFilterDate } from '@/lib/filter-date'
import type {
  ExtendedColumnFilter,
  ExtendedColumnSort,
  FilterOperator,
  FilterVariant,
} from '@/types/data-table'
import { COMPLETED, NOT_STARTED } from './order-tracking'
import { checklistOrder } from './stage-colors'
import type { Order } from '../types/orders'

/**
 * The Orders page's quick filters. A preset is nothing but a saved set of
 * ordinary table filters plus a sort: applying one writes those into the URL
 * exactly as the rule builder would, so the server needs no notion of presets,
 * links and the back button keep working, and staff can adjust a preset after
 * picking it.
 *
 * Dates are written as concrete days when a preset is applied, so a page left
 * open past midnight shows its preset as edited and Reset brings it up to date.
 */

export type OrderPresetId =
  | 'in-production'
  | 'overdue'
  | 'due-this-week'
  | 'urgent'
  | 'ready'
  | 'ready-owing'
  | 'unpaid'

/** What a non-zero count means: drives the count bubble's colour. */
export type OrderPresetTone = 'neutral' | 'danger' | 'warning' | 'success'

interface PresetRule {
  /** A column id on the orders table (not always a key of `Order`). */
  id: string
  value: string | string[]
  variant: FilterVariant
  operator: FilterOperator
}

export interface OrderPreset {
  /** One of `OrderPresetId`, or `stage-<stage id>` for a stage preset. */
  id: string
  label: string
  group: 'production' | 'front-desk' | 'stage'
  tone: OrderPresetTone
  /** A stage preset's stage, whose colour its chip carries. */
  stageName?: string
  rules: (today: Date) => PresetRule[]
  sort: { id: string; desc: boolean }[]
}

const pending: PresetRule = {
  id: 'status',
  value: ['pending'],
  variant: 'multiSelect',
  operator: 'inArray',
}
const ready: PresetRule = {
  id: 'status',
  value: ['ready'],
  variant: 'multiSelect',
  operator: 'inArray',
}
const active: PresetRule = {
  id: 'outcome',
  value: ['active'],
  variant: 'multiSelect',
  operator: 'inArray',
}

function addDays(date: Date, days: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

export const ORDER_PRESETS: OrderPreset[] = [
  {
    id: 'in-production',
    label: 'In production',
    group: 'production',
    tone: 'neutral',
    rules: () => [
      pending,
      active,
      {
        id: 'stage',
        value: [COMPLETED],
        variant: 'multiSelect',
        operator: 'notInArray',
      },
    ],
    sort: [{ id: 'orderNumber', desc: false }],
  },
  {
    id: 'overdue',
    label: 'Overdue',
    group: 'production',
    tone: 'danger',
    rules: (today) => [
      {
        id: 'targetDate',
        value: serializeFilterDate(today),
        variant: 'dateRange',
        operator: 'lt',
      },
      pending,
      active,
    ],
    sort: [{ id: 'targetDate', desc: false }],
  },
  {
    id: 'due-this-week',
    label: 'Due this week',
    group: 'production',
    tone: 'neutral',
    rules: (today) => [
      {
        id: 'targetDate',
        value: [
          serializeFilterDate(today),
          serializeFilterDate(addDays(today, 6)),
        ],
        variant: 'dateRange',
        operator: 'isBetween',
      },
      pending,
      active,
    ],
    sort: [{ id: 'targetDate', desc: false }],
  },
  {
    id: 'urgent',
    label: 'Urgent',
    group: 'production',
    tone: 'warning',
    rules: () => [
      {
        id: 'isUrgent',
        value: 'true',
        variant: 'boolean',
        operator: 'eq',
      },
      {
        id: 'status',
        value: ['pending', 'ready'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      active,
    ],
    sort: [{ id: 'targetDate', desc: false }],
  },
  {
    id: 'ready',
    label: 'Ready for pickup',
    group: 'front-desk',
    tone: 'success',
    rules: () => [ready, active],
    sort: [{ id: 'readyAt', desc: false }],
  },
  {
    id: 'ready-owing',
    label: 'Ready, owes money',
    group: 'front-desk',
    tone: 'neutral',
    rules: () => [
      ready,
      active,
      {
        id: 'balanceDue',
        value: '0',
        variant: 'number',
        operator: 'gt',
      },
    ],
    sort: [{ id: 'readyAt', desc: false }],
  },
  {
    // Anything still owed on, wherever the garment is — partly paid counts,
    // and so does a collected order handed over on credit. Oldest sale first.
    id: 'unpaid',
    label: 'Unpaid',
    group: 'front-desk',
    tone: 'warning',
    rules: () => [
      active,
      {
        id: 'balanceDue',
        value: '0',
        variant: 'number',
        operator: 'gt',
      },
    ],
    sort: [{ id: 'invoiceDate', desc: false }],
  },
]

interface CatalogStage {
  id: string
  name: string
  sortOrder: number
  isActive: boolean
}

/**
 * One preset per active stage, in checklist order. Picking a stage shows every
 * open order that hasn't got past it: its current stage is that one or any
 * earlier one, or it hasn't started — so "Stitching" is everything still
 * waiting on stitching. Built from the live catalog, so a stage staff add,
 * retire or reorder changes the chips with no code change.
 */
export function stagePresets(stages: CatalogStage[]): OrderPreset[] {
  const ordered = checklistOrder(stages)
  return ordered.map((stage, index) => ({
    id: `stage-${stage.id}`,
    label: stage.name,
    group: 'stage',
    tone: 'neutral',
    stageName: stage.name,
    rules: () => [
      {
        id: 'stage',
        value: [
          NOT_STARTED,
          ...ordered.slice(0, index + 1).map((entry) => entry.name),
        ],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      {
        id: 'status',
        value: ['pending', 'ready'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      active,
    ],
    sort: [{ id: 'targetDate', desc: false }],
  }))
}

const PREFIX = 'preset:'

/** The preset's rules as table filter state, tagged with where they came from. */
export function presetFilters(
  preset: OrderPreset,
  today: Date,
): ExtendedColumnFilter<Order>[] {
  return preset.rules(today).map((rule, index) => ({
    ...rule,
    id: rule.id as ExtendedColumnFilter<Order>['id'],
    filterId: `${PREFIX}${preset.id}:${index}`,
  }))
}

export function presetSort(preset: OrderPreset): ExtendedColumnSort<Order>[] {
  return preset.sort as ExtendedColumnSort<Order>[]
}

function sameSort(
  current: { id: string; desc: boolean }[],
  expected: { id: string; desc: boolean }[],
) {
  return (
    current.length === expected.length &&
    current.every(
      (sort, index) =>
        sort.id === expected[index].id && sort.desc === expected[index].desc,
    )
  )
}

function ruleKey({
  id,
  operator,
  value,
}: Pick<PresetRule, 'id' | 'operator' | 'value'>) {
  const values = Array.isArray(value) ? value : [value]
  // Order doesn't matter for list operators, but it does for a range's bounds.
  const normalized =
    operator === 'isBetween'
      ? values
      : [...values].sort((a, b) => a.localeCompare(b))
  return JSON.stringify([id, operator, normalized])
}

export type PresetMatch =
  | { kind: 'all' }
  | { kind: 'preset'; preset: OrderPreset }
  | { kind: 'edited'; preset: OrderPreset }
  | { kind: 'custom' }

/**
 * Which preset, if any, the current filters are. A preset is on only when the
 * filters are exactly its rules for today (joined with "all rules"); filters
 * that started from a preset and were changed since are reported as edited, so
 * the bar can offer to reset them rather than silently dropping the selection.
 * Given the current sorting, a preset re-sorted since it was picked (Overdue
 * flipped to latest first) is reported as edited too.
 */
export function matchPreset(
  filters: Pick<
    ExtendedColumnFilter<Order>,
    'id' | 'operator' | 'value' | 'filterId'
  >[],
  joinOperator: 'and' | 'or',
  today: Date,
  presets: OrderPreset[] = ORDER_PRESETS,
  sorting?: { id: string; desc: boolean }[],
): PresetMatch {
  if (filters.length === 0) return { kind: 'all' }

  const current = filters.map(ruleKey).sort()
  if (joinOperator === 'and') {
    for (const preset of presets) {
      const expected = preset.rules(today).map(ruleKey).sort()
      if (
        expected.length === current.length &&
        expected.every((key, index) => key === current[index])
      ) {
        return sorting === undefined || sameSort(sorting, preset.sort)
          ? { kind: 'preset', preset }
          : { kind: 'edited', preset }
      }
    }
  }

  const origin = filters
    .map((filter) => filter.filterId)
    .find((filterId) => filterId.startsWith(PREFIX))
    ?.slice(PREFIX.length)
    .split(':')[0]
  const preset = presets.find((entry) => entry.id === origin)
  return preset ? { kind: 'edited', preset } : { kind: 'custom' }
}
