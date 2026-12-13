import { render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { withNuqsTestingAdapter } from 'nuqs/adapters/testing'
import { describe, expect, it, vi } from 'vitest'

import { apiClient } from '@/lib/api'
import { listResponse } from '@/lib/list-fixtures'
import { ProductionDashboardPage } from './production-dashboard'

vi.mock('@/lib/api', () => ({ apiClient: { get: vi.fn() } }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    ...props
  }: {
    children: React.ReactNode
    to: string
  } & Record<string, unknown>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

const stages = [
  { id: 's1', name: 'Cutting', sortOrder: 1, isActive: true, workerIds: [] },
  { id: 's2', name: 'Stitching', sortOrder: 2, isActive: true, workerIds: [] },
]

const order = {
  id: 'order-1',
  orderNumber: 41,
  invoiceDate: '2026-11-01',
  customerId: 'customer-1',
  customerName: 'Ali Hassan',
  material: 'Zabrjad 1',
  isUrgent: true,
  status: 'pending',
  outcome: 'active',
  targetDate: null,
  stages: [],
  currentStage: 'Stitching',
  repairs: [],
}

interface Rule {
  id: string
  value: string | string[]
}

const stageCounts: Record<string, number> = {
  'Not started': 2,
  Cutting: 5,
  Stitching: 3,
  Completed: 1,
}

vi.mocked(apiClient.get).mockImplementation((url: string) => {
  const { pathname, searchParams } = new URL(url, 'http://localhost')
  if (pathname === '/order-stages') {
    return Promise.resolve({ data: listResponse(stages) })
  }
  const rules = JSON.parse(searchParams.get('filters') ?? '[]') as Rule[]
  const stage = rules.find((rule) => rule.id === 'stage')
  const total = stage
    ? stageCounts[(stage.value as string[])[0]]
    : rules.some((rule) => rule.id === 'isUrgent')
      ? 1
      : 0
  const rows = total > 0 && searchParams.get('perPage') !== '1' ? [order] : []
  return Promise.resolve({ data: { ...listResponse(rows), total } })
})

function renderPage(searchParams = '') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ProductionDashboardPage />
    </QueryClientProvider>,
    { wrapper: withNuqsTestingAdapter({ searchParams }) },
  )
}

describe('production dashboard', () => {
  it('counts orders in each stage and totals them', async () => {
    renderPage()
    expect(
      await screen.findByRole('link', { name: 'Cutting: 5 orders' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Not started: 2 orders' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Stitching: 3 orders' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Awaiting ready: 1 order' }),
    ).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByText('11 in production')).toBeTruthy(),
    )
    expect(
      screen
        .getByRole('link', { name: 'Cutting: 5 orders' })
        .getAttribute('href'),
    ).toMatch(/^\/orders\?sort=.*&filters=.*Cutting/)
  })

  it('lists urgent orders, and reports an empty late list for the chosen days', async () => {
    renderPage('?lateDays=14')
    const urgent = screen
      .getByRole('heading', { name: /urgent orders/i })
      .closest('section')!
    expect(await within(urgent).findByText('ORD-41')).toBeTruthy()
    expect(within(urgent).getByText('Ali Hassan')).toBeTruthy()

    const late = screen
      .getByRole('heading', { name: /waiting too long/i })
      .closest('section')!
    expect(within(late).getByText(/more than 14 days ago/)).toBeTruthy()
    expect(
      await within(late).findByText('Nothing older than 14 days is waiting.'),
    ).toBeTruthy()

    const lateRequest = vi
      .mocked(apiClient.get)
      .mock.calls.map(([url]) => url)
      .map((url) => decodeURIComponent(url))
      .find((url) => url.includes('invoiceDate'))
    expect(lateRequest).toContain('"operator":"lt"')
  })
})
