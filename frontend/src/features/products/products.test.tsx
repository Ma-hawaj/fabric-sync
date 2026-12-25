import { describe, expect, it, vi } from 'vitest'
import type * as ApiModule from '@/lib/api'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { apiClient } from '@/lib/api'
import { captureDownloads } from '@/lib/download-fixtures'
import { allRowsKey, listResponse } from '@/lib/list-fixtures'
import { ProductsPage } from './products'
import type { Product } from './types/product'
import type { ProductGroup } from './types/product-group'

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))

// An inventory user, so the stock row actions are offered.
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    user: { id: 'u1', name: 'Staff', email: '', roles: ['inventory'] },
  }),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { children?: React.ReactNode }) => <a>{props.children}</a>,
  useNavigate: () => vi.fn(),
}))

const PRODUCTS: Product[] = [
  {
    id: 'p1',
    name: 'Cufflinks',
    sku: 'CL-1',
    unitPrice: 4.5,
    familyId: null,
    familyName: null,
    priceOverridden: true,
    isActive: true,
    lowStock: false,
    locations: [{ locationId: 'l1', location: 'Seef', quantity: 6 }],
  },
]

const SIZE: Product = {
  id: 'v1',
  name: 'Shemagh M',
  sku: 'SH-M',
  unitPrice: 35,
  familyId: 'f1',
  familyName: 'Shemagh',
  priceOverridden: false,
  isActive: true,
  lowStock: false,
  locations: [{ locationId: 'l1', location: 'Seef', quantity: 14 }],
}

// What GET /product-groups returns for that page: a family with its size
// nested, and the ungrouped product as a row of its own.
const GROUPS: ProductGroup[] = [
  {
    id: 'f1',
    kind: 'family',
    name: 'Shemagh',
    sku: null,
    familyId: 'f1',
    unitPrice: 35,
    variantCount: 1,
    overrideCount: 0,
    isActive: true,
    totalQuantity: 14,
    lowStockCount: 0,
    lowStock: false,
    locations: SIZE.locations,
    variants: [SIZE],
  },
  {
    ...PRODUCTS[0],
    kind: 'product',
    familyId: null,
    variantCount: 0,
    overrideCount: 0,
    totalQuantity: 6,
    lowStockCount: 0,
    variants: [],
  },
]

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(
    ['products', 'groups', 'page=1&perPage=10'],
    listResponse(GROUPS),
  )
  client.setQueryData(
    allRowsKey('locations'),
    listResponse(
      ['Seef', 'Riffa'].map((name, index) => ({
        id: `l${index + 1}`,
        name,
        receivesOrders: true,
        holdsStock: true,
        producesOrders: false,
        isActive: true,
      })),
    ),
  )
  render(
    <QueryClientProvider client={client}>
      <NuqsTestingAdapter searchParams="?perPage=10">
        <ProductsPage />
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  )
}

describe('ProductsPage', () => {
  it('lists families with their sizes folded away until expanded', async () => {
    renderPage()

    expect(await screen.findByText('Shemagh')).toBeTruthy()
    expect(screen.getByText('Cufflinks')).toBeTruthy()
    expect(screen.queryByText('Shemagh M')).toBeNull()

    fireEvent.click(
      screen.getByRole('button', { name: 'Show sizes of Shemagh' }),
    )
    expect(screen.getByText('Shemagh M')).toBeTruthy()
  })

  it('exports every matching product as an Excel file', async () => {
    // The table reads its page from the cache; the only request is the
    // export's own, which asks for every product (sizes included, flat).
    vi.mocked(apiClient.get).mockResolvedValue({ data: listResponse(GROUPS) })
    const { filenames, click } = captureDownloads()
    renderPage()

    expect(await screen.findByText('Cufflinks')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Excel (.xlsx)' }),
    )
    await vi.waitFor(() => expect(click).toHaveBeenCalled())

    expect(filenames[0]).toMatch(/^products-\d{4}-\d{2}-\d{2}\.xlsx$/)
    const urls = vi.mocked(apiClient.get).mock.calls.map(([url]) => url)
    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/^\/product-groups\?/)
    expect(urls[0]).not.toContain('perPage=')
  })

  it('moves a size between locations from its row, but not a whole family', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: SIZE })
    renderPage()

    // A family row's stock is its sizes' added up: a size is what moves.
    const familyRow = (await screen.findByText('Shemagh')).closest('tr')!
    fireEvent.click(
      familyRow.querySelector('button[aria-label="Actions"]') as Element,
    )
    expect(
      await screen.findByRole('menuitem', { name: 'Add Size' }),
    ).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Move Stock' })).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Show sizes of Shemagh' }),
    )
    const sizeRow = screen.getByText('Shemagh M').closest('tr')!
    fireEvent.click(
      sizeRow.querySelector('button[aria-label="Actions"]') as Element,
    )
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move Stock' }))

    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(
      screen.getByRole('combobox', { name: 'From location' }).textContent,
    ).toContain('Seef (14)')
    fireEvent.click(screen.getByRole('combobox', { name: 'To location' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Riffa' }))
    fireEvent.change(screen.getByLabelText('Quantity to move'), {
      target: { value: '4' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move Stock' }))
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/products/v1/stock/transfer',
        { fromLocationId: 'l1', toLocationId: 'l2', quantity: 4 },
      ),
    )
  })
})
