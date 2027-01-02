import { serializeFilterDate } from '@/lib/filter-date'
import type { PresetRule, TablePreset } from '@/lib/table-presets'
import { COMPLETED, NOT_STARTED } from './order-tracking'
import { checklistOrder } from './stage-colors'

/**
 * The Orders page's quick filters: production and pickup presets, plus one
 * "up to this stage" preset per active stage. The mechanics (applying,
 * matching, counts) are shared with every table, in `@/lib/table-presets`.
 * Money presets live on the Invoices page (`invoice-presets.ts`): what is
 * owed is the invoice's, not a garment's.
 */

export type OrderPresetId =
  | 'to-print'
  | 'in-production'
  | 'overdue'
  | 'due-this-week'
  | 'urgent'
  | 'ready'

export interface OrderPreset extends TablePreset {
  /** One of `OrderPresetId`, or `stage-<stage id>` for a stage preset. */
  id: string
  group: 'production' | 'front-desk' | 'stage'
  /** A stage preset's stage, whose colour its chip carries. */
  stageName?: string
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

/**
 * Orders still being made with no current sheet in the workshop: the print
 * queue, urgent ones first and then by promised date.
 */
export const TO_PRINT_PRESET: OrderPreset = {
  id: 'to-print',
  label: 'To print',
  group: 'production',
  tone: 'danger',
  rules: () => [
    {
      id: 'sheetStatus',
      value: ['not_printed', 'changed'],
      variant: 'multiSelect',
      operator: 'inArray',
    },
    pending,
    active,
  ],
  sort: [
    { id: 'isUrgent', desc: true },
    { id: 'targetDate', desc: false },
  ],
}

export const ORDER_PRESETS: OrderPreset[] = [
  TO_PRINT_PRESET,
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
