import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { withNuqsTestingAdapter } from 'nuqs/adapters/testing'
import { describe, expect, it, vi } from 'vitest'

import { DataTableQuickFilters } from '@/components/data-table/data-table-quick-filters'
import { useDataTable } from '@/hooks/use-data-table'
import { useListParams } from '@/hooks/use-list-params'
import { listResponse } from '@/lib/list-fixtures'
import { toApiSearchParams } from '@/lib/list-params'
import { presetFilters } from '@/lib/table-presets'
import { INVOICE_PRESETS } from '../lib/invoice-presets'
import { getInvoiceColumns } from './invoice-columns'
import type { Invoice } from '../types/invoices'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

const columns = getInvoiceColumns(
  [],
  [],
  [],
  vi.fn(),
  vi.fn(),
  vi.fn(),
  vi.fn(),
  vi.fn(),
)
const data: Invoice[] = []
const groups = [INVOICE_PRESETS]

function Harness() {
  const { table } = useDataTable({ data, columns, enableAdvancedFilter: true })
  const { searchParams } = useListParams({ columns })
  return (
    <>
      <DataTableQuickFilters
        table={table}
        queryName="invoices"
        endpoint="/invoices"
        allLabel="All invoices"
        noun={{ one: 'invoice', other: 'invoices' }}
        groups={groups}
      />
      <output data-testid="filters">{searchParams.get('filters') ?? ''}</output>
    </>
  )
}

function renderBar(counts: Partial<Record<string, number>>) {
  const client = new QueryClient()
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  for (const preset of INVOICE_PRESETS) {
    const search = toApiSearchParams({
      page: 1,
      perPage: 1,
      sorting: [],
      filters: presetFilters(preset, today),
      joinOperator: 'and',
    }).toString()
    client.setQueryData(['invoices', search], {
      ...listResponse([]),
      total: counts[preset.id] ?? 0,
    })
  }
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
    { wrapper: withNuqsTestingAdapter() },
  )
}

describe('invoice quick filters', () => {
  it('shows the money presets with their counts', () => {
    renderBar({ unpaid: 7, 'ready-owing': 1, 'collected-owing': 2 })
    expect(
      screen.getByRole('button', { name: 'Unpaid, 7 invoices' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Ready, owes money, 1 invoice' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', {
        name: 'Collected, owes money, 2 invoices',
      }),
    ).toBeTruthy()
  })

  it('filters by payment status when Unpaid is picked', async () => {
    renderBar({ unpaid: 7 })
    const unpaid = screen.getByRole('button', { name: /^unpaid/i })
    fireEvent.click(unpaid)
    await waitFor(() =>
      expect(unpaid.getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByTestId('filters').textContent).toContain(
      '"id":"paymentStatus"',
    )
  })
})
