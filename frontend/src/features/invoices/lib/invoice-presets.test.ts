import { describe, expect, it } from 'vitest'

import { toApiSearchParams } from '@/lib/list-params'
import { presetFilters } from '@/lib/table-presets'
import { INVOICE_PRESETS } from './invoice-presets'
import type { InvoicePresetId } from './invoice-presets'

const today = new Date(2026, 11, 11)

function request(id: InvoicePresetId) {
  const preset = INVOICE_PRESETS.find((entry) => entry.id === id)!
  const search = toApiSearchParams({
    page: 1,
    perPage: 1,
    sorting: [],
    filters: presetFilters(preset, today),
    joinOperator: 'and',
  })
  return JSON.parse(search.get('filters')!) as unknown[]
}

describe('invoice presets', () => {
  it('counts partly paid invoices as unpaid, whatever the garments are doing', () => {
    expect(request('unpaid')).toEqual([
      {
        id: 'paymentStatus',
        value: ['unpaid', 'partial'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
    ])
  })

  it('finds invoices with something ready and money still owed', () => {
    expect(request('ready-owing')).toEqual([
      {
        id: 'readinessStatus',
        value: ['ready', 'partially_ready'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      {
        id: 'paymentStatus',
        value: ['unpaid', 'partial'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
    ])
  })

  it('finds invoices whose garments have all gone home still owing', () => {
    expect(request('collected-owing')).toEqual([
      {
        id: 'readinessStatus',
        value: ['collected'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      {
        id: 'paymentStatus',
        value: ['unpaid', 'partial'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
    ])
  })

  it('lists the oldest sale first', () => {
    for (const preset of INVOICE_PRESETS) {
      expect(preset.sort).toEqual([{ id: 'date', desc: false }])
    }
  })
})
