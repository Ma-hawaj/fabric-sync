import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiGetMock } from '@/lib/list-fixtures'
import { NewMaterialDialog } from './new-material-dialog'

const { apiGet, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  apiClient: { get: apiGet, post: apiPost },
  ApiError: class ApiError extends Error {},
}))

const WAREHOUSE = {
  id: 'loc-1',
  name: 'Main Warehouse',
  isActive: true,
  holdsStock: true,
  producesOrders: false,
  receivesOrders: false,
}

function renderDialog() {
  const onOpenChange = vi.fn()
  apiPost.mockReset().mockResolvedValue({
    data: { id: 'fam-1', name: 'Zabrjad', colourCount: 2 },
  })
  apiGet
    .mockClear()
    .mockImplementation(apiGetMock({ '/locations': [WAREHOUSE] }))
  const client = new QueryClient()
  client.setQueryData(['default-location'], {
    defaultLocationId: 'loc-1',
    defaultLocation: WAREHOUSE,
  })
  render(
    <QueryClientProvider client={client}>
      <NewMaterialDialog open onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  )
  return { onOpenChange }
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('NewMaterialDialog', () => {
  it('creates a family and its colours in one request', async () => {
    const { onOpenChange } = renderDialog()
    type('Family name', 'Zabrjad')
    // The first colour is named after the family until typed over.
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe(
      'Zabrjad 1',
    )
    type('Junior price', '25')
    type('Normal price', '30')
    type('Large price', '35')
    type('SKU', 'ZA-1')
    type('Quantity', '12.5')
    fireEvent.click(screen.getByRole('button', { name: 'Add Another Colour' }))
    expect(screen.getByLabelText<HTMLInputElement>('Colour 2 name').value).toBe(
      'Zabrjad 2',
    )
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText<HTMLInputElement>('Search location...')
          .value,
      ).toBe('Main Warehouse'),
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Create Family with 2 Colours' }),
    )
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/material-families', {
        name: 'Zabrjad',
        juniorPrice: 25,
        normalPrice: 30,
        largePrice: 35,
        colours: [
          {
            name: 'Zabrjad 1',
            sku: 'ZA-1',
            unit: 'meters',
            entries: [{ locationId: 'loc-1', quantity: 12.5 }],
          },
          { name: 'Zabrjad 2', sku: null, unit: 'meters', entries: [] },
        ],
      }),
    )
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('flags a colour listed twice and sends nothing', async () => {
    renderDialog()
    type('Family name', 'Zabrjad')
    for (const label of ['Junior price', 'Normal price', 'Large price'])
      type(label, '30')
    fireEvent.click(screen.getByRole('button', { name: 'Add Another Colour' }))
    type('Colour 2 name', 'zabrjad 1')
    fireEvent.click(
      screen.getByRole('button', { name: 'Create Family with 2 Colours' }),
    )
    expect(
      await screen.findByText('This colour is already listed.'),
    ).toBeTruthy()
    expect(apiPost).not.toHaveBeenCalled()
  })

  it('still offers a single material on its own', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Single Material' }))
    expect(screen.queryByLabelText('Family name')).toBeNull()
    expect(screen.getByLabelText('Family')).toBeTruthy()
    expect(
      screen.queryByPlaceholderText('Search material by name or SKU...'),
    ).toBeNull()
  })
})
