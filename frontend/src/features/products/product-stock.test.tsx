import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiGetMock } from '@/lib/list-fixtures'
import { AddProductStockDialog } from './components/add-product-stock-dialog'
import { ProductFormPage } from './product-form'
import type { Product } from './types/product'

const { apiGet, apiPost, apiPatch } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  apiClient: { get: apiGet, post: apiPost, patch: apiPatch },
  ApiError: class ApiError extends Error {},
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

const PRODUCT: Product = {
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
}
const LOCATION = {
  id: 'l1',
  name: 'Seef',
  isActive: true,
  holdsStock: true,
  producesOrders: false,
  receivesOrders: false,
}

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['default-location'], {
    defaultLocationId: 'l1',
    defaultLocation: LOCATION,
  })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  apiPost.mockReset().mockResolvedValue({ data: PRODUCT })
  apiPatch.mockReset().mockResolvedValue({ data: PRODUCT })
  const lists = apiGetMock({
    '/locations': [LOCATION],
    '/product-families': [],
  })
  apiGet
    .mockReset()
    .mockImplementation((path: string) =>
      path === '/products/p1'
        ? Promise.resolve({ data: PRODUCT })
        : lists(path),
    )
})

describe('product stock', () => {
  it('edits a product without offering or sending stock', async () => {
    renderWithClient(<ProductFormPage productId="p1" />)
    const name = await screen.findByLabelText('Name')
    expect(screen.queryByText(/stock/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /location/i })).toBeNull()

    fireEvent.change(name, { target: { value: 'Silver Cufflinks' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalled())
    const [path, body] = apiPatch.mock.calls[0]
    expect(path).toBe('/products/p1')
    expect(body.name).toBe('Silver Cufflinks')
    expect(body).not.toHaveProperty('entries')
    expect(apiPost).not.toHaveBeenCalled()
  })

  it('still takes opening stock for a new product', () => {
    renderWithClient(<ProductFormPage />)
    expect(screen.getByText('Opening Stock')).toBeTruthy()
  })

  it('adds stock through its own dialog', async () => {
    const onOpenChange = vi.fn()
    renderWithClient(
      <AddProductStockDialog product={PRODUCT} onOpenChange={onOpenChange} />,
    )
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText<HTMLInputElement>('Search location...')
          .value,
      ).toBe('Seef'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Enter a quantity.')).toBeTruthy()
    expect(apiPost).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Quantity'), {
      target: { value: '5' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/products/p1/stock', {
        entries: [{ locationId: 'l1', quantity: 5 }],
      }),
    )
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })
})
