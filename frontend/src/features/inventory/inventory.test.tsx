import { describe, expect, it, vi } from 'vitest'
import type * as ApiModule from '@/lib/api'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { apiClient } from '@/lib/api'
import { apiGetMock } from '@/lib/list-fixtures'
import { InventoryPage } from './inventory'
import type { Material, MaterialGroup } from './types/inventory'

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))

const store = { locationId: 'loc-1', location: 'Main Store', quantity: 4 }

function colour(id: string, name: string, own: boolean): Material {
  return {
    id,
    name,
    sku: `GS-${id}`,
    unit: 'meters',
    familyId: 'fam-1',
    family: 'Zabrjad',
    juniorPrice: own ? 18 : 14,
    normalPrice: own ? 25 : 20,
    largePrice: own ? 27 : 22,
    priceOverridden: own,
    lowStock: false,
    locations: [store],
  }
}

const GROUPS: MaterialGroup[] = [
  {
    id: 'mat-linen',
    kind: 'material',
    name: 'Italian Linen',
    sku: 'IL-400',
    unit: 'meters',
    familyId: null,
    juniorPrice: 25,
    normalPrice: 35,
    largePrice: 45,
    colourCount: 0,
    overrideCount: 0,
    lowStockCount: 0,
    lowStock: false,
    totalQuantity: 4,
    locations: [store],
    colours: [],
  },
  {
    id: 'fam-1',
    kind: 'family',
    name: 'Zabrjad',
    sku: null,
    unit: 'meters',
    familyId: 'fam-1',
    juniorPrice: 14,
    normalPrice: 20,
    largePrice: 22,
    colourCount: 2,
    overrideCount: 1,
    lowStockCount: 0,
    lowStock: false,
    totalQuantity: 8,
    locations: [{ ...store, quantity: 8 }],
    colours: [
      colour('c1', 'Zabrjad 1', false),
      colour('c2', 'Zabrjad 2', true),
    ],
  },
]

describe('InventoryPage', () => {
  it('pages by family and expands a family into its colours', async () => {
    vi.mocked(apiClient.get).mockImplementation(
      apiGetMock({ '/material-groups': GROUPS, '/locations': [] }),
    )
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <NuqsTestingAdapter>
          <InventoryPage />
        </NuqsTestingAdapter>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Italian Linen')).toBeTruthy()
    expect(screen.getByText('2 colours')).toBeTruthy()
    expect(screen.getByText('8 meters')).toBeTruthy()
    expect(screen.queryByText('Zabrjad 1')).toBeNull()

    const toggle = screen.getByRole('button', {
      name: 'Show colours of Zabrjad',
    })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Zabrjad 1')).toBeTruthy()
    expect(screen.getByText('Zabrjad 2')).toBeTruthy()
    // Only the colour priced on its own is flagged.
    expect(screen.getAllByText('Own price')).toHaveLength(1)
    // An ungrouped material has nothing to expand.
    expect(
      screen.queryByRole('button', { name: 'Show colours of Italian Linen' }),
    ).toBeNull()

    fireEvent.click(toggle)
    expect(screen.queryByText('Zabrjad 1')).toBeNull()
  })

  it('exports every matching row, not just the page, as a CSV download', async () => {
    vi.mocked(apiClient.get).mockImplementation(
      apiGetMock({ '/material-groups': GROUPS, '/locations': [] }),
    )
    const blobs: Blob[] = []
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob)
      return 'blob:inventory'
    })
    URL.revokeObjectURL = vi.fn()
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <NuqsTestingAdapter searchParams="?page=2&perPage=10">
          <InventoryPage />
        </NuqsTestingAdapter>
      </QueryClientProvider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Export' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV (.csv)' }))
    await vi.waitFor(() => expect(click).toHaveBeenCalled())

    const urls = vi
      .mocked(apiClient.get)
      .mock.calls.map(([url]) => url)
      .filter((url) => url.startsWith('/material-groups'))
    // The table asked for its page; the export asked for everything.
    expect(urls.some((url) => url.includes('perPage=10'))).toBe(true)
    const exported = urls.at(-1) ?? ''
    expect(exported).not.toContain('page=')
    expect(exported).not.toContain('perPage=')

    const csv = await blobs[0].text()
    expect(csv.split('\r\n')).toHaveLength(4) // header + three materials
    expect(csv).toContain('Zabrjad,Zabrjad 2,GS-c2,meters,18,25,27,Yes,4')
    click.mockRestore()
  })
})
