import { serializeFilterDate } from '@/lib/filter-date'
import { FILTERS_KEY, SORT_KEY } from '@/lib/list-params'
import { COMPLETED, NOT_STARTED } from '@/features/orders/lib/order-tracking'
import { checklistOrder } from '@/features/orders/lib/stage-colors'
import { presetFilters, presetSort } from '@/features/orders/lib/order-presets'
import type { OrderPreset } from '@/features/orders/lib/order-presets'
import type { RepairListItem } from '@/features/orders/types/orders'
import type { ExtendedColumnFilter } from '@/types/data-table'

/**
 * The production dashboard's numbers and lists. Each one is an ordinary
 * `OrderPreset` — a set of orders-table filters plus a sort — so a count is
 * the same `GET /orders` request its "View" link opens on the Orders page, and
 * the two can never disagree. Nothing here needs the server to know about the
 * dashboard.
 *
 * "In production" throughout means an active order that hasn't been marked
 * ready yet (`status = pending`): a ready garment is the front desk's, not the
 * workshop's.
 */

/** Choices offered for the "older than N days" list. */
export const LATE_DAY_OPTIONS = [3, 5, 7, 10, 14, 21, 30] as const
export const DEFAULT_LATE_DAYS = 10

type PresetRule = ReturnType<OrderPreset['rules']>[number]

/**
 * `extra` narrowed to active orders not yet marked ready that aren't back for
 * a repair. A garment in for rework belongs to the repairs workflow and is
 * timed from when the repair was booked in (see `lateRepairsRequest`), not from
 * when it was first ordered, so it is left out of every order figure here.
 */
function rulesWith(...extra: PresetRule[]): PresetRule[] {
  return [
    ...extra,
    {
      id: 'hasActiveRepair',
      value: 'false',
      variant: 'boolean',
      operator: 'eq',
    },
    {
      id: 'status',
      value: ['pending'],
      variant: 'multiSelect',
      operator: 'inArray',
    },
    {
      id: 'outcome',
      value: ['active'],
      variant: 'multiSelect',
      operator: 'inArray',
    },
  ]
}

interface CatalogStage {
  id: string
  name: string
  sortOrder: number
  isActive: boolean
}

export interface StageBucket {
  preset: OrderPreset
  /** The Stage label the orders table shows, for its colour. */
  stageName: string
  /** What staff read; differs from `stageName` only for Completed. */
  label: string
  description?: string
}

/**
 * One bucket per place an in-production order can sit: not started, each
 * active stage in checklist order, and every stage done but not yet marked
 * ready. Each is an exact match on the order's current stage, so the buckets
 * add up to everything in production. Built from the live catalog, so a stage
 * staff add or retire changes the dashboard with no code change.
 *
 * Preset ids are prefixed `dashboard-` so the Orders page's quick filters don't
 * mistake one for their own "up to stage" chip of the same stage.
 */
export function stageBuckets(stages: CatalogStage[]): StageBucket[] {
  const bucket = (
    key: string,
    stageName: string,
    label: string,
    description?: string,
  ): StageBucket => ({
    stageName,
    label,
    description,
    preset: {
      id: `dashboard-stage-${key}`,
      label,
      group: 'stage',
      tone: 'neutral',
      stageName,
      rules: () =>
        rulesWith({
          id: 'stage',
          value: [stageName],
          variant: 'multiSelect',
          operator: 'inArray',
        }),
      sort: [{ id: 'targetDate', desc: false }],
    },
  })

  return [
    bucket('not-started', NOT_STARTED, NOT_STARTED, 'No stage recorded yet'),
    // A catalog stage named like one of the synthetic buckets would match
    // the very same orders and count them twice; the synthetic bucket covers it.
    ...checklistOrder(stages)
      .filter((stage) => stage.name !== NOT_STARTED && stage.name !== COMPLETED)
      .map((stage) => bucket(stage.id, stage.name, stage.name)),
    bucket(
      'completed',
      COMPLETED,
      'Awaiting ready',
      'Every stage done, not marked ready',
    ),
  ]
}

/** Urgent orders still in the workshop, nearest promised date first. */
export const URGENT_PRESET: OrderPreset = {
  id: 'dashboard-urgent',
  label: 'Urgent',
  group: 'production',
  tone: 'warning',
  rules: () =>
    rulesWith({
      id: 'isUrgent',
      value: 'true',
      variant: 'boolean',
      operator: 'eq',
    }),
  sort: [{ id: 'targetDate', desc: false }],
}

function addDays(date: Date, days: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

/**
 * Orders placed more than `days` days ago and still not ready, oldest first.
 * "More than" is strict: an order placed exactly ten days ago isn't past ten
 * days yet, so the cut-off is the day before `today - days`.
 */
export function latePreset(days: number): OrderPreset {
  return {
    id: 'dashboard-late',
    label: `Older than ${days} days`,
    group: 'production',
    tone: 'danger',
    rules: (today) =>
      rulesWith({
        id: 'invoiceDate',
        value: serializeFilterDate(addDays(today, -days)),
        variant: 'dateRange',
        operator: 'lt',
      }),
    sort: [{ id: 'invoiceDate', desc: false }],
  }
}

/** A `days` value from the URL, kept to something sensible. */
export function clampLateDays(
  days: number | null | undefined,
  fallback: number = DEFAULT_LATE_DAYS,
): number {
  if (days == null || !Number.isFinite(days)) return fallback
  return Math.min(365, Math.max(1, Math.round(days)))
}

/** Choices offered for the "repairs older than N days" list. */
export const REPAIR_DAY_OPTIONS = [1, 2, 3, 5, 7, 10, 14] as const
export const DEFAULT_REPAIR_DAYS = 3

/** Repair statuses where the garment is still with the workshop. */
export const REPAIR_IN_WORKSHOP = ['open', 'in_progress'] as const

/**
 * Repairs booked in more than `days` days ago and not yet done, oldest first.
 * A repair is timed from `reportedOn` — the day it came back — which is its own
 * start, unrelated to when the garment was first ordered. Same strict
 * "more than" cut-off as `latePreset`.
 */
export function lateRepairsRequest(
  days: number,
  today: Date,
): {
  filters: ExtendedColumnFilter<RepairListItem>[]
  sort: { id: string; desc: boolean }[]
} {
  return {
    filters: [
      {
        id: 'reportedOn',
        value: serializeFilterDate(addDays(today, -days)),
        variant: 'dateRange',
        operator: 'lt',
        filterId: 'reportedOn',
      },
      {
        id: 'status',
        value: [...REPAIR_IN_WORKSHOP],
        variant: 'multiSelect',
        operator: 'inArray',
        filterId: 'status',
      },
    ],
    sort: [{ id: 'reportedOn', desc: false }],
  }
}

/**
 * The Repairs page showing repairs still in the workshop, oldest first. Its
 * toolbar filters one URL key per column and the Reported column isn't one of
 * them, so the link can't carry the cut-off: the oldest — the late ones — are
 * at the top instead.
 */
export function repairsHref(): string {
  const search = new URLSearchParams()
  search.set('status', REPAIR_IN_WORKSHOP.join(','))
  search.set(SORT_KEY, JSON.stringify([{ id: 'reportedOn', desc: false }]))
  return `/repairs?${search.toString()}`
}

/**
 * The Orders page showing exactly a preset's orders. The filters go in the
 * same `filters`/`sort` URL keys the table's rule builder writes, so the page
 * opens with those rules in place and staff can adjust them from there.
 */
export function ordersHref(preset: OrderPreset, today: Date): string {
  const search = new URLSearchParams()
  search.set(SORT_KEY, JSON.stringify(presetSort(preset)))
  search.set(FILTERS_KEY, JSON.stringify(presetFilters(preset, today)))
  return `/orders?${search.toString()}`
}

/** Whole calendar days from `date` to `today`. */
export function daysSince(date: Date, today: Date): number {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  return Math.max(
    0,
    Math.round((today.getTime() - start.getTime()) / 86_400_000),
  )
}
