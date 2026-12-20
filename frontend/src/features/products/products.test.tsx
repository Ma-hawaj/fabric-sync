import { describe, expect, it, vi } from 'vitest'
import type * as ApiModule from '@/lib/api'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { apiClient } from '@/lib/api'
import { captureDownloads } from '@/lib/download-fixtures'
import { allRowsKey, listResponse } from '@/lib/list-fixtures'
import { ProductsPage } from './products'
import type { Product } from './types/product'

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { children?: React.ReactNode }) => <a>{props.children}</a>,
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

describe('ProductsPage', () => {
  it('exports every matching product as an Excel file', async () => {
    // The table reads its page from the cache; the only request is the
    // export's own, which asks for every row.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(
      ['products', 'page=1&perPage=10'],
      listResponse(PRODUCTS),
    )
    client.setQueryData(allRowsKey('locations'), listResponse([]))
    vi.mocked(apiClient.get).mockResolvedValue({ data: listResponse(PRODUCTS) })
    const { filenames, click } = captureDownloads()

    render(
      <QueryClientProvider client={client}>
        <NuqsTestingAdapter searchParams="?perPage=10">
          <ProductsPage />
        </NuqsTestingAdapter>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Cufflinks')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Excel (.xlsx)' }),
    )
    await vi.waitFor(() => expect(click).toHaveBeenCalled())

    expect(filenames[0]).toMatch(/^products-\d{4}-\d{2}-\d{2}\.xlsx$/)
    const urls = vi.mocked(apiClient.get).mock.calls.map(([url]) => url)
    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/^\/products\?/)
    expect(urls[0]).not.toContain('perPage=')
  })
})
