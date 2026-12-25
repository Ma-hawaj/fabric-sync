import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { withNuqsTestingAdapter } from 'nuqs/adapters/testing'
import type { OnUrlUpdateFunction } from 'nuqs/adapters/testing'
import { describe, expect, it, vi } from 'vitest'

import { useDataTable } from '@/hooks/use-data-table'
import { useListParams } from '@/hooks/use-list-params'
import { listResponse } from '@/lib/list-fixtures'
import { toApiSearchParams } from '@/lib/list-params'
import { presetFilters } from '@/lib/table-presets'
import { ORDER_PRESETS } from '../lib/order-presets'
import { getOrderColumns } from './order-columns'
import { OrderQuickFilters } from './order-quick-filters'
import type { Order } from '../types/orders'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

const columns = getOrderColumns(
  [],
  [],
  [],
  [],
  () => {},
  () => {},
)
const data: Order[] = []

function Harness() {
  const { table } = useDataTable({
    data,
    columns,
    enableAdvancedFilter: true,
  })
  const { searchParams } = useListParams({ columns })
  return (
    <>
      <OrderQuickFilters table={table} />
      <output data-testid="filters">{searchParams.get('filters') ?? ''}</output>
      <output data-testid="sort">{searchParams.get('sort') ?? ''}</output>
    </>
  )
}

function renderBar(
  counts: Partial<Record<string, number>>,
  onUrlUpdate?: OnUrlUpdateFunction,
) {
  const client = new QueryClient()
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  for (const preset of ORDER_PRESETS) {
    const search = toApiSearchParams({
      page: 1,
      perPage: 1,
      sorting: [],
      filters: presetFilters(preset, today),
      joinOperator: 'and',
    }).toString()
    const total = counts[preset.id] ?? 0
    client.setQueryData(['orders', search], {
      ...listResponse([]),
      total,
    })
  }
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
    { wrapper: withNuqsTestingAdapter({ onUrlUpdate }) },
  )
}

describe('order quick filters', () => {
  it('shows each preset with its count', () => {
    renderBar({ overdue: 4, ready: 9 })
    expect(screen.getByRole('button', { name: /overdue, 4/i })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /ready for pickup, 9/i }),
    ).toBeTruthy()
    expect(
      screen
        .getByRole('button', { name: 'All orders' })
        .getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('applies a preset as ordinary filters and sort, and clears it on a second click', async () => {
    renderBar({ overdue: 4 })
    const overdue = screen.getByRole('button', { name: /overdue/i })

    fireEvent.click(overdue)
    await waitFor(() =>
      expect(overdue.getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByTestId('filters').textContent).toContain(
      '"id":"targetDate"',
    )
    expect(screen.getByTestId('sort').textContent).toBe(
      '[{"id":"targetDate","desc":false}]',
    )

    fireEvent.click(overdue)
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'All orders' })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    )
    expect(screen.getByTestId('filters').textContent).toBe('')
  })

  it('adds a history entry per chip click, so Back returns to the last preset', async () => {
    const onUrlUpdate = vi.fn<OnUrlUpdateFunction>()
    renderBar({ overdue: 4, urgent: 2 }, onUrlUpdate)

    fireEvent.click(screen.getByRole('button', { name: /^overdue/i }))
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: /^urgent/i }))
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalledTimes(2))

    for (const [update] of onUrlUpdate.mock.calls) {
      expect(update.options.history).toBe('push')
    }
  })
})
