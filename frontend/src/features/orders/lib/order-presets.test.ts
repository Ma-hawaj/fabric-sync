import { describe, expect, it } from 'vitest'

import { toApiSearchParams } from '@/lib/list-params'
import { matchPreset as matchAny, presetFilters } from '@/lib/table-presets'
import { ORDER_PRESETS, stagePresets } from './order-presets'
import type { OrderPreset, OrderPresetId } from './order-presets'

/** Matches against the order presets unless a test passes its own. */
function matchPreset(
  filters: Parameters<typeof matchAny>[0],
  join: 'and' | 'or',
  day: Date,
  presets: OrderPreset[] = ORDER_PRESETS,
  sorting?: { id: string; desc: boolean }[],
) {
  return matchAny(filters, join, day, presets, sorting)
}

const today = new Date(2026, 11, 11)
const preset = (id: OrderPresetId) =>
  ORDER_PRESETS.find((entry) => entry.id === id)!

function request(id: OrderPresetId) {
  const search = toApiSearchParams({
    page: 1,
    perPage: 1,
    sorting: [],
    filters: presetFilters(preset(id), today),
    joinOperator: 'and',
  })
  return JSON.parse(search.get('filters')!) as unknown[]
}

describe('order presets', () => {
  it('writes overdue as before today, still pending and active', () => {
    expect(request('overdue')).toEqual([
      {
        id: 'targetDate',
        value: '2026-12-11',
        variant: 'dateRange',
        operator: 'lt',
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
    ])
  })

  it('covers seven calendar days for due this week, today included', () => {
    expect(request('due-this-week')[0]).toMatchObject({
      id: 'targetDate',
      operator: 'isBetween',
      value: ['2026-12-11', '2026-12-17'],
    })
  })

  it('crosses a month end when counting the week', () => {
    const filters = presetFilters(
      preset('due-this-week'),
      new Date(2026, 11, 29),
    )
    expect(filters[0]?.value).toEqual(['2026-12-29', '2027-01-04'])
  })

  it('leaves money presets to the invoices page', () => {
    expect(ORDER_PRESETS.map((entry) => entry.id)).not.toContain('unpaid')
    expect(ORDER_PRESETS.map((entry) => entry.id)).not.toContain('ready-owing')
  })

  it('tags every rule with the preset it came from', () => {
    for (const entry of ORDER_PRESETS) {
      for (const filter of presetFilters(entry, today)) {
        expect(filter.filterId.startsWith(`preset:${entry.id}:`)).toBe(true)
      }
    }
  })

  it('recognises a preset whatever order its rules and values are in', () => {
    const filters = presetFilters(preset('urgent'), today)
      .reverse()
      .map((filter) =>
        Array.isArray(filter.value)
          ? { ...filter, value: [...filter.value].reverse() }
          : filter,
      )
    const match = matchPreset(filters, 'and', today)
    expect(match.kind).toBe('preset')
    expect(match.kind === 'preset' && match.preset.id).toBe('urgent')
  })

  it('reports no filters as all orders', () => {
    expect(matchPreset([], 'and', today)).toEqual({ kind: 'all' })
  })

  it('reports a preset with an extra rule as edited', () => {
    const filters = [
      ...presetFilters(preset('ready'), today),
      {
        id: 'customerName' as const,
        value: 'ali',
        variant: 'text' as const,
        operator: 'iLike' as const,
        filterId: 'abc',
      },
    ]
    const match = matchPreset(filters, 'and', today)
    expect(match.kind).toBe('edited')
    expect(match.kind === 'edited' && match.preset.id).toBe('ready')
  })

  it("reports yesterday's overdue filters as edited, so Reset updates them", () => {
    const yesterday = new Date(2026, 11, 10)
    const filters = presetFilters(preset('overdue'), yesterday)
    expect(matchPreset(filters, 'and', today).kind).toBe('edited')
  })

  it('reports a preset re-sorted since it was picked as edited', () => {
    const filters = presetFilters(preset('overdue'), today)
    const own = preset('overdue').sort
    expect(matchPreset(filters, 'and', today, ORDER_PRESETS, own).kind).toBe(
      'preset',
    )
    const flipped = own.map((sort) => ({ ...sort, desc: !sort.desc }))
    const match = matchPreset(filters, 'and', today, ORDER_PRESETS, flipped)
    expect(match.kind).toBe('edited')
    expect(match.kind === 'edited' && match.preset.id).toBe('overdue')
  })

  it('does not treat "any rule" as the preset', () => {
    const filters = presetFilters(preset('ready'), today)
    expect(matchPreset(filters, 'or', today).kind).toBe('edited')
  })

  it('reports hand-built filters as custom', () => {
    expect(
      matchPreset(
        [
          {
            id: 'customerName',
            value: 'ali',
            operator: 'iLike',
            filterId: 'abc',
          },
        ],
        'and',
        today,
      ).kind,
    ).toBe('custom')
  })
})

describe('stage presets', () => {
  const stages = [
    { id: 's3', name: 'Stitching', sortOrder: 3, isActive: true },
    { id: 's1', name: 'Order cutting', sortOrder: 1, isActive: true },
    { id: 's2', name: 'Cutting', sortOrder: 2, isActive: true },
    { id: 'old', name: 'Hemming', sortOrder: 4, isActive: false },
    { id: 's5', name: 'Ironing', sortOrder: 5, isActive: true },
  ]

  it('offers one chip per active stage, in checklist order', () => {
    expect(stagePresets(stages).map((entry) => entry.label)).toEqual([
      'Order cutting',
      'Cutting',
      'Stitching',
      'Ironing',
    ])
  })

  it('includes every earlier stage and not-started orders in a stage', () => {
    const stitching = stagePresets(stages).find(
      (entry) => entry.label === 'Stitching',
    )!
    expect(presetFilters(stitching, today)[0]).toMatchObject({
      id: 'stage',
      operator: 'inArray',
      value: ['Not started', 'Order cutting', 'Cutting', 'Stitching'],
    })
  })

  it('leaves out collected and closed orders', () => {
    const first = stagePresets(stages)[0]
    expect(presetFilters(first, today).slice(1)).toMatchObject([
      { id: 'status', value: ['pending', 'ready'] },
      { id: 'outcome', value: ['active'] },
    ])
  })

  it('recognises a stage preset when matching against the stage list', () => {
    const presets = [...ORDER_PRESETS, ...stagePresets(stages)]
    const cutting = presets.find((entry) => entry.label === 'Cutting')!
    const match = matchPreset(
      presetFilters(cutting, today),
      'and',
      today,
      presets,
    )
    expect(match.kind === 'preset' && match.preset.id).toBe('stage-s2')
  })
})
