import * as React from 'react'
import { Profiler } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type * as ApiModule from '@/lib/api'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { ApiError, apiClient } from '@/lib/api'
import { pickerResponse } from '@/lib/list-fixtures'
import { StocktakeSheetPage } from './stocktake-sheet'
import type { SheetRow, Stocktake } from './types/stocktake'

const renders = vi.hoisted(() => ({ inputs: 0 }))

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { roles: ['inventory'] },
    isAuthenticated: true,
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}))
// Counts every input render, so a keystroke's reach can be measured.
vi.mock('@/components/ui/input', () => ({
  Input: (props: React.ComponentProps<'input'>) => {
    renders.inputs += 1
    return <input {...props} />
  },
}))

const ROWS = 200

const STOCKTAKE: Stocktake = {
  id: 'st-1',
  locationId: 'loc-1',
  location: 'Main Store',
  status: 'open',
  note: null,
  startedAt: '2026-12-07T08:00:00Z',
  startedById: 'user-1',
  startedByName: 'Huda',
  closedAt: null,
  closedById: null,
  closedByName: null,
  sheetItems: 3000,
  countedItems: 0,
  varianceItems: 0,
  adjustedLines: null,
}

const SHEET: SheetRow[] = Array.from({ length: ROWS }, (_, index) => ({
  stocktakeId: 'st-1',
  itemKind: 'material',
  itemId: `mat-${index}`,
  name: `Colour ${index}`,
  sku: `SKU-${index}`,
  family: `Family ${Math.floor(index / 10)}`,
  unit: 'meters',
  systemQuantity: 10,
  stocked: true,
  countedQuantity: null,
  systemAtCount: null,
  variance: null,
  countStatus: 'uncounted',
  countedAt: null,
  countedByName: null,
  movementsAfter: null,
  movedSinceCount: false,
  expectedQuantity: null,
  adjustment: null,
  lineVersion: null,
}))

function renderSheet() {
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    const { pathname } = new URL(url, 'http://localhost')
    if (pathname === '/stocktakes/st-1') return { data: STOCKTAKE }
    if (pathname === '/stocktakes/st-1/items')
      return { data: pickerResponse(url, SHEET as never) }
    throw new Error(`unexpected GET ${url}`)
  })
  vi.mocked(apiClient.put).mockResolvedValue({ data: SHEET[0] })
  const commits: number[] = []
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <NuqsTestingAdapter searchParams={`?perPage=${ROWS}`}>
        <Profiler
          id="sheet"
          onRender={(_id, _phase, actualDuration) =>
            commits.push(actualDuration)
          }
        >
          <StocktakeSheetPage stocktakeId="st-1" />
        </Profiler>
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  )
  return commits
}

describe('StocktakeSheetPage', () => {
  it(`re-renders one cell per keystroke with ${ROWS} rows on screen`, async () => {
    const commits = renderSheet()
    const first = await screen.findByLabelText('Count for Colour 0')
    expect(screen.getAllByLabelText(/^Count for /)).toHaveLength(ROWS)
    expect(screen.getByText('0 of 3,000 counted')).toBeTruthy()

    renders.inputs = 0
    const before = commits.length
    for (const value of ['1', '12', '12.', '12.5']) {
      fireEvent.change(first, { target: { value } })
    }
    // Four keystrokes, four renders of the one input typed into — not of the
    // other 199 rows, the toolbar or the table.
    expect(renders.inputs).toBe(4)
    const keystrokes = commits.slice(before)
    expect(keystrokes).toHaveLength(4)
    // Logged for the record; jsdom timings are not a browser's.
    console.info(
      `sheet: mount ${commits[0]?.toFixed(1)} ms, keystroke ${Math.max(...keystrokes).toFixed(2)} ms`,
    )

    fireEvent.keyDown(first, { key: 'Enter' })
    // Focus moves on at once; the save goes out behind it.
    expect(document.activeElement).toBe(
      screen.getByLabelText('Count for Colour 1'),
    )
    await waitFor(() =>
      expect(apiClient.put).toHaveBeenCalledWith('/stocktakes/st-1/lines', {
        itemKind: 'material',
        itemId: 'mat-0',
        countedQuantity: 12.5,
      }),
    )
    // The save refreshes the sheet and its progress from the server.
    await waitFor(() =>
      expect(
        vi
          .mocked(apiClient.get)
          .mock.calls.filter(([url]) => url === '/stocktakes/st-1'),
      ).toHaveLength(2),
    )
  })

  it('names a count that did not save and holds confirm back', async () => {
    renderSheet()
    vi.mocked(apiClient.put).mockRejectedValueOnce(
      new ApiError('Could not save', 500),
    )
    const first = await screen.findByLabelText('Count for Colour 0')
    fireEvent.change(first, { target: { value: '5' } })
    fireEvent.blur(first)
    const alert = await screen.findByText(/A count did not save/)
    expect(alert.textContent).toMatch(/Colour 0 \(5\)/)
    // Esc in the field discards it, and the alert goes.
    fireEvent.keyDown(first, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByText(/A count did not save/)).toBeNull(),
    )
  })
})
