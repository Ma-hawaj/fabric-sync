import { describe, expect, it } from 'vitest'

import { toApiSearchParams } from '@/lib/list-params'
import { ORDER_PRESETS, matchPreset, presetFilters } from './order-presets'
import type { OrderPresetId } from './order-presets'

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

  it('counts any order with money owed as unpaid, collected ones included', () => {
    expect(request('unpaid')).toEqual([
      {
        id: 'outcome',
        value: ['active'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      { id: 'balanceDue', value: '0', variant: 'number', operator: 'gt' },
    ])
    expect(preset('unpaid').sort).toEqual([{ id: 'invoiceDate', desc: false }])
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
