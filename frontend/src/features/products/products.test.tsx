import { describe, expect, it, vi } from 'vitest'
import type * as ApiModule from '@/lib/api'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { apiClient } from '@/lib/api'
import { apiGetMock } from '@/lib/list-fixtures'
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
    isActive: true,
    lowStock: false,
    locations: [{ locationId: 'l1', location: 'Seef', quantity: 6 }],
  },
]

describe('ProductsPage', () => {
  it('exports every matching product as an Excel file', async () => {
    vi.mocked(apiClient.get).mockImplementation(
      apiGetMock({ '/products': PRODUCTS, '/locations': [] }),
    )
    URL.createObjectURL = vi.fn(() => 'blob:products')
    URL.revokeObjectURL = vi.fn()
    const downloads: string[] = []
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download)
      })

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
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

    expect(downloads[0]).toMatch(/^products-\d{4}-\d{2}-\d{2}\.xlsx$/)
    const exported =
      vi
        .mocked(apiClient.get)
        .mock.calls.map(([url]) => url)
        .filter((url) => url.startsWith('/products'))
        .at(-1) ?? ''
    expect(exported).not.toContain('perPage=')
    click.mockRestore()
  })
})
