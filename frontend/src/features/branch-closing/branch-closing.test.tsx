import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { apiClient } from '@/lib/api'
import { listResponse } from '@/lib/list-fixtures'
import type { Role } from '@/lib/permissions'
import { BranchClosingPage } from './branch-closing'
import { closureFixture, reportFixture } from './test-fixtures'
import type { BranchDayReport } from './types/branch-closing'

let roles: Role[]
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    user: { id: 'staff-1', name: 'Sara', roles },
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))

let report: BranchDayReport

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <NuqsTestingAdapter
        searchParams={`?branchId=${report.branchId}`}
        hasMemory
      >
        <BranchClosingPage />
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  )
}

function type(label: string | RegExp, value: string) {
  const input = screen.getByLabelText(label)
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}

beforeEach(() => {
  roles = ['sales']
  report = reportFixture()
  vi.spyOn(apiClient, 'get').mockImplementation((path) => {
    const data =
      path === '/branch-closing'
        ? report
        : path === '/branch-closing/status'
          ? {
              branchId: report.branchId,
              branchName: report.branchName,
              date: report.date,
              requireOpening: false,
              openingRecorded: true,
              closed: false,
            }
          : path === '/users'
            ? [{ id: 'staff-1', name: 'Sara', email: null }]
            : path === '/me/preferences'
              ? { defaultLocationId: null, defaultLocation: null }
              : listResponse([])
    return Promise.resolve({ data })
  })
})
afterEach(() => vi.restoreAllMocks())

describe('BranchClosingPage', () => {
  it('closes a day against the figures on screen', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: null })
    renderPage()
    await screen.findByRole('button', { name: 'Close day' })
    type(/^Cash taken out/, '50')
    type(/^Cash left in the drawer/, '19.5')
    type(/^Benefit total/, '0')
    type(/^Card total/, '0')
    const table = await screen.findByRole('table', {
      name: 'Expected against counted',
    })
    expect(table.textContent).toContain('Cash19.50019.500Matches')
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    await waitFor(() => expect(post).toHaveBeenCalledOnce())
    expect(post).toHaveBeenCalledWith('/branch-closing/closures', {
      branchId: report.branchId,
      date: '2026-12-20',
      fingerprint: 'fingerprint-1',
      counts: {
        cashAdded: 0,
        cashRemoved: 50,
        removalReference: '',
        actualCash: 19.5,
        actualBenefit: 0,
        actualCard: 0,
        notes: '',
      },
    })
  })

  it('will not close on an unexplained difference', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: null })
    renderPage()
    await screen.findByRole('button', { name: 'Close day' })
    type(/^Cash left in the drawer/, '60')
    type(/^Benefit total/, '0')
    type(/^Card total/, '0')
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText(/Explain the difference/)).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps what was typed when the figures refresh', async () => {
    renderPage()
    await screen.findByRole('button', { name: 'Close day' })
    type(/^Cash left in the drawer/, '60')
    report = reportFixture({ fingerprint: 'fingerprint-2' })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' })
          .disabled,
      ).toBe(false),
    )
    expect(
      screen.getByLabelText<HTMLInputElement>(/^Cash left in the drawer/).value,
    ).toBe('60')
  })

  it('asks for the opening cash first', async () => {
    report = reportFixture({
      opening: null,
      carriedCash: { date: '2026-12-19', amount: 40 },
    })
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: null })
    renderPage()
    await screen.findByText(/left BHD 40\.000 in the drawer/)
    expect(screen.queryByRole('button', { name: 'Close day' })).toBeNull()
    type(/^Cash counted/, '40')
    fireEvent.click(screen.getByRole('button', { name: 'Save opening cash' }))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/branch-closing/openings', {
        branchId: report.branchId,
        date: '2026-12-20',
        amount: 40,
        notes: '',
      }),
    )
  })

  it('locks a closed day and lets a manager reopen it', async () => {
    report = reportFixture({ closure: closureFixture() })
    roles = ['manager']
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: null })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen day' }))
    expect(screen.queryByRole('button', { name: 'Add expense' })).toBeNull()
    type('Reason', 'Closed too early')
    fireEvent.click(screen.getByRole('button', { name: 'Reopen day' }))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/branch-closing/closures/closure-1/reopen',
        { reason: 'Closed too early' },
      ),
    )
  })

  it('hides managers’ actions from sales staff', async () => {
    report = reportFixture({ closure: closureFixture() })
    renderPage()
    await screen.findByText('Half a dinar short')
    expect(screen.queryByRole('button', { name: 'Reopen day' })).toBeNull()
    expect(screen.queryByText(/Require opening cash/)).toBeNull()
  })

  it('shows what changed after closing and which days are still open', async () => {
    const [payment] = report.activity
    report = reportFixture({
      closure: closureFixture(),
      laterChanges: [{ before: payment, after: null }],
      revisedComparison: closureFixture().comparison,
      unclosedDates: ['2026-12-18'],
    })
    renderPage()
    expect(await screen.findByText('Changed after closing')).toBeTruthy()
    expect(screen.getByText(/7\.000 Cash no longer counts here/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /18 Dec 2026/ })).toBeTruthy()
  })

  it('lists an invoice edited after closing though the count still stands', async () => {
    const [payment] = report.activity
    const sale = { ...payment, kind: 'sale' as const, method: null }
    report = reportFixture({
      closure: closureFixture(),
      laterChanges: [{ before: sale, after: { ...sale, amount: 9 } }],
    })
    renderPage()
    expect(await screen.findByText('Changed after closing')).toBeTruthy()
    expect(screen.getByText(/BHD 7\.000 is now BHD 9\.000/)).toBeTruthy()
  })
})
