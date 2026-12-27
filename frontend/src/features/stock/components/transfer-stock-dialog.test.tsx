import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TransferStockDialog } from './transfer-stock-dialog'
import type { TransferItem } from './transfer-stock-dialog'
import type { Material } from '@/features/inventory/types/inventory'
import type { Location } from '@/features/locations/types/location'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: { post },
  ApiError: class ApiError extends Error {},
}))
const material: Material = {
  id: 'm1',
  name: 'Cotton',
  sku: null,
  familyId: null,
  family: null,
  priceOverridden: false,
  lowStock: false,
  unit: 'meters',
  juniorPrice: 10,
  normalPrice: 20,
  largePrice: 30,
  locations: [{ locationId: 'a', location: 'Warehouse', quantity: 10 }],
}
const locations: Location[] = [
  {
    id: 'a',
    name: 'Warehouse',
    isActive: true,
    holdsStock: true,
    producesOrders: false,
    receivesOrders: false,
  },
  {
    id: 'b',
    name: 'Workshop',
    isActive: true,
    holdsStock: true,
    producesOrders: false,
    receivesOrders: false,
  },
  {
    id: 'c',
    name: 'Retired',
    isActive: false,
    holdsStock: true,
    producesOrders: false,
    receivesOrders: false,
  },
  {
    id: 'd',
    name: 'Pickup Only',
    isActive: true,
    holdsStock: false,
    producesOrders: false,
    receivesOrders: true,
  },
]
const materialItem: TransferItem = { kind: 'material', ...material }
const productItem: TransferItem = {
  kind: 'product',
  id: 'p1',
  name: 'Cufflinks',
  locations: [{ locationId: 'a', location: 'Warehouse', quantity: 5 }],
}
function renderDialog(item: TransferItem = materialItem) {
  post.mockReset().mockResolvedValue({ data: {} })
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const close = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <TransferStockDialog
        item={item}
        locations={locations}
        onOpenChange={close}
      />
    </QueryClientProvider>,
  )
  return { close, invalidate }
}
async function chooseDestination() {
  fireEvent.click(screen.getByRole('combobox', { name: 'To location' }))
  expect(screen.queryByRole('option', { name: 'Retired' })).toBeNull()
  expect(screen.queryByRole('option', { name: 'Pickup Only' })).toBeNull()
  expect(screen.queryByRole('option', { name: /Warehouse/ })).toBeNull()
  fireEvent.click(await screen.findByRole('option', { name: 'Workshop' }))
}
describe('move stock dialog', () => {
  it('moves stock once and refreshes material and order availability', async () => {
    const { close, invalidate } = renderDialog()
    expect(
      screen.getByRole('combobox', { name: 'From location' }).textContent,
    ).toContain('Warehouse')
    await chooseDestination()
    expect(
      screen.getByRole('combobox', { name: 'To location' }).textContent,
    ).toContain('Workshop')
    fireEvent.change(screen.getByLabelText('Quantity to move'), {
      target: { value: '3.25' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move Stock' }))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/materials/m1/stock/transfer', {
        fromLocationId: 'a',
        toLocationId: 'b',
        quantity: 3.25,
      }),
    )
    await waitFor(() => expect(close).toHaveBeenCalledWith(false))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['materials'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['orders'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stock-movements'] })
  })
  it('moves product stock through the products endpoint', async () => {
    const { close, invalidate } = renderDialog(productItem)
    expect(
      screen.getByRole('combobox', { name: 'From location' }).textContent,
    ).toContain('Warehouse (5)')
    await chooseDestination()
    fireEvent.change(screen.getByLabelText('Quantity to move'), {
      target: { value: '2' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move Stock' }))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/products/p1/stock/transfer', {
        fromLocationId: 'a',
        toLocationId: 'b',
        quantity: 2,
      }),
    )
    await waitFor(() => expect(close).toHaveBeenCalledWith(false))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['products'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['invoice-product'] })
  })
  it('does not close a newer dialog when an earlier move finishes', async () => {
    let finish: (value: unknown) => void = () => {}
    post.mockReset().mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const client = new QueryClient()
    const close = vi.fn()
    const dialog = (item: TransferItem | null) => (
      <QueryClientProvider client={client}>
        <TransferStockDialog
          item={item}
          locations={locations}
          onOpenChange={close}
        />
      </QueryClientProvider>
    )
    const { rerender } = render(dialog(materialItem))
    await chooseDestination()
    fireEvent.change(screen.getByLabelText('Quantity to move'), {
      target: { value: '3' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move Stock' }))
    await waitFor(() => expect(post).toHaveBeenCalled())
    // Cancelled while saving, then another item opened.
    rerender(dialog(null))
    rerender(dialog(productItem))
    expect(screen.getByText('Cufflinks')).toBeTruthy()
    finish({ data: {} })
    await waitFor(() => expect(client.isMutating()).toBe(0))
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByText('Cufflinks')).toBeTruthy()
  })
  it('blocks an excessive quantity before sending the request', async () => {
    renderDialog()
    await chooseDestination()
    fireEvent.change(screen.getByLabelText('Quantity to move'), {
      target: { value: '11' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move Stock' }))
    await screen.findByText('This is more than the available stock.')
    expect(post).not.toHaveBeenCalled()
  })
  it('keeps the dialog open when the server refuses a stale stock balance', async () => {
    const { close } = renderDialog()
    post.mockRejectedValue(new Error('stock changed'))
    await chooseDestination()
    fireEvent.change(screen.getByLabelText('Quantity to move'), {
      target: { value: '3' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move Stock' }))
    await waitFor(() => expect(post).toHaveBeenCalled())
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Move Stock' })
          .hasAttribute('disabled'),
      ).toBe(false),
    )
    expect(close).not.toHaveBeenCalled()
  })
})
