import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { withNuqsTestingAdapter } from 'nuqs/adapters/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

let stagesFail = false
let lastRepairRules: Rule[] = []
const repair = {
  id: 'repair-1',
  orderId: 'order-9',
  orderNumber: 77,
  customerId: 'customer-9',
  customerName: 'Hamad Saleh',
  garment: 'Toyobo White',
  reason: 'Shorten sleeves',
  reportedOn: '2026-12-01',
  status: 'in_progress',
}
const premadeRepair = {
  ...repair,
  id: 'repair-2',
  orderId: null,
  orderNumber: null,
  garment: 'White Thobe L',
}
let lateDelay: Promise<void> | null = null

vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
  const { pathname, searchParams } = new URL(url, 'http://localhost')
  if (pathname === '/order-stages') {
    if (stagesFail) throw new Error('boom')
    return Promise.resolve({ data: listResponse(stages) })
  }
  const rules = JSON.parse(searchParams.get('filters') ?? '[]') as Rule[]
  if (pathname === '/repairs') {
    lastRepairRules = rules
    const rows = rules.some((rule) => rule.id === 'reportedOn')
      ? [repair, premadeRepair]
      : []
    return { data: { ...listResponse(rows), total: rows.length } }
  }
  if (lateDelay && rules.some((rule) => rule.id === 'invoiceDate')) {
    await lateDelay
  }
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
    { wrapper: withNuqsTestingAdapter({ searchParams, hasMemory: true }) },
  )
}

describe('production dashboard', () => {
  beforeEach(() => {
    stagesFail = false
    lateDelay = null
  })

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
      .getByRole('heading', { name: /^waiting too long/i })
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

  it('says the stage catalog failed instead of showing a partial total', async () => {
    stagesFail = true
    renderPage()
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /couldn't load the production stages/i,
    )
    expect(screen.queryByText(/in production$/)).toBeNull()
    expect(screen.queryByRole('link', { name: /not started:/i })).toBeNull()
  })

  it("doesn't present the previous cut-off's rows as the new one's", async () => {
    renderPage('?lateDays=3')
    const late = screen
      .getByRole('heading', { name: /^waiting too long/i })
      .closest('section')!
    await waitFor(() => expect(late.textContent).toMatch(/more than 3 days/))

    let release!: () => void
    lateDelay = new Promise((resolve) => (release = resolve))
    fireEvent.click(within(late).getByRole('combobox', { name: 'Older than' }))
    const option = await screen.findByRole('option', { name: '30 days' })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)

    await waitFor(() => expect(late.textContent).toMatch(/more than 30 days/))
    expect(within(late).queryByText(/Nothing older than/)).toBeNull()
    expect(within(late).queryByText(/Nothing older than 3 days/)).toBeNull()
    expect(late.querySelector('[data-slot="skeleton"]')).toBeTruthy()

    release()
    expect(
      await within(late).findByText('Nothing older than 30 days is waiting.'),
    ).toBeTruthy()
  })

  it('lists late repairs timed from when they were booked in, and keeps them out of the order lists', async () => {
    renderPage('?repairDays=5')
    const repairs = screen
      .getByRole('heading', { name: /repairs waiting too long/i })
      .closest('section')!
    expect(await within(repairs).findByText('ORD-77')).toBeTruthy()
    // A premade item has no order number, so it goes by its name.
    expect(within(repairs).getByText('Premade')).toBeTruthy()
    expect(within(repairs).getByText('White Thobe L')).toBeTruthy()
    expect(within(repairs).getAllByText('Shorten sleeves')).toHaveLength(2)
    expect(within(repairs).getAllByText('In progress')).toHaveLength(2)
    expect(within(repairs).getByText(/more than 5 days ago/)).toBeTruthy()
    expect(lastRepairRules.map((rule) => rule.id)).toEqual([
      'reportedOn',
      'status',
    ])

    const orderRequests = vi
      .mocked(apiClient.get)
      .mock.calls.map(([url]) => decodeURIComponent(url))
      .filter((url) => url.startsWith('/orders?'))
    // The print queue is the Orders page's own preset. It needs no such rule:
    // only a collected order can be back for a repair.
    const timed = orderRequests.filter((url) => !url.includes('"sheetStatus"'))
    expect(timed.length).toBeGreaterThan(0)
    for (const url of timed) {
      expect(url).toContain('"id":"hasActiveRepair","value":"false"')
    }
  })
})
