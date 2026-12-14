import { describe, expect, it } from 'vitest'

import { stagePresets } from '@/features/orders/lib/order-presets'
import { matchPreset } from '@/lib/table-presets'
import {
  URGENT_PRESET,
  clampLateDays,
  daysSince,
  latePreset,
  ordersHref,
  stageBuckets,
} from './production-dashboard'

const stages = [
  { id: 's2', name: 'Stitching', sortOrder: 2, isActive: true },
  { id: 's1', name: 'Cutting', sortOrder: 1, isActive: true },
  { id: 's3', name: 'Old stage', sortOrder: 3, isActive: false },
]
const today = new Date(2026, 11, 13)

describe('stage buckets', () => {
  it('lists not started, the active stages in order, then awaiting ready', () => {
    expect(stageBuckets(stages).map((bucket) => bucket.label)).toEqual([
      'Not started',
      'Cutting',
      'Stitching',
      'Awaiting ready',
    ])
  })

  it('leaves out a catalog stage named like a synthetic bucket, so nothing counts twice', () => {
    const labels = stageBuckets([
      ...stages,
      { id: 's4', name: 'Completed', sortOrder: 4, isActive: true },
      { id: 's5', name: 'Not started', sortOrder: 0, isActive: true },
    ]).map((bucket) => bucket.stageName)
    expect(labels).toEqual(['Not started', 'Cutting', 'Stitching', 'Completed'])
  })

  it('matches exactly one current stage among orders in production', () => {
    const cutting = stageBuckets(stages)[1].preset.rules(today)
    expect(cutting).toEqual([
      {
        id: 'stage',
        value: ['Cutting'],
        variant: 'multiSelect',
        operator: 'inArray',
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
    const done = stageBuckets(stages)[3].preset.rules(today)[0]
    expect(done.value).toEqual(['Completed'])
  })
})

describe('urgent and late orders', () => {
  it('keeps urgent to orders not yet ready', () => {
    expect(URGENT_PRESET.rules(today)).toContainEqual(
      expect.objectContaining({ id: 'isUrgent', value: 'true' }),
    )
    expect(URGENT_PRESET.rules(today)).toContainEqual(
      expect.objectContaining({ id: 'status', value: ['pending'] }),
    )
  })

  it('counts an order as late only once it is more than N days old', () => {
    const [rule] = latePreset(10).rules(today)
    // Strictly before 3 December: placed on the 2nd (11 days) is in, the
    // 3rd (exactly 10 days) is not.
    expect(rule).toEqual({
      id: 'invoiceDate',
      value: '2026-12-03',
      variant: 'dateRange',
      operator: 'lt',
    })
    expect(latePreset(10).sort).toEqual([{ id: 'invoiceDate', desc: false }])
  })

  it('keeps a days value from the URL in range', () => {
    expect(clampLateDays(null)).toBe(10)
    expect(clampLateDays(0)).toBe(1)
    expect(clampLateDays(7)).toBe(7)
    expect(clampLateDays(5000)).toBe(365)
    expect(clampLateDays(Number.NaN)).toBe(10)
  })

  it('counts calendar days since an order was placed', () => {
    expect(daysSince(new Date(2026, 11, 13, 18, 30), today)).toBe(0)
    expect(daysSince(new Date(2026, 11, 2, 9), today)).toBe(11)
  })
})

describe('orders links', () => {
  it('opens the Orders page with the rules and sort in its URL keys', () => {
    const href = ordersHref(URGENT_PRESET, today)
    const [path, query] = href.split('?')
    expect(path).toBe('/orders')
    const search = new URLSearchParams(query)
    expect(JSON.parse(search.get('sort')!)).toEqual([
      { id: 'targetDate', desc: false },
    ])
    const filters = JSON.parse(search.get('filters')!) as {
      id: string
      filterId: string
    }[]
    expect(filters.map((filter) => filter.id)).toEqual([
      'isUrgent',
      'status',
      'outcome',
    ])
  })

  it("isn't mistaken for the Orders page's own up-to-stage chip", () => {
    const bucket = stageBuckets(stages)[2].preset
    const filters = JSON.parse(
      new URLSearchParams(ordersHref(bucket, today).split('?')[1]).get(
        'filters',
      )!,
    ) as Parameters<typeof matchPreset>[0]
    expect(matchPreset(filters, 'and', today, stagePresets(stages)).kind).toBe(
      'custom',
    )
  })
})
