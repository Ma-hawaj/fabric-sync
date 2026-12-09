import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { allRowsKey, listResponse } from '@/lib/list-fixtures'
import type { Location } from '@/features/locations/types/location'
import { ReorderLevelsDialog } from './reorder-levels-dialog'
import type { ReorderItem } from './reorder-levels-dialog'

const { put } = vi.hoisted(() => ({ put: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: { put },
  ApiError: class ApiError extends Error {},
}))

const LOCATIONS: Location[] = [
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
    name: 'Shop',
    isActive: true,
    holdsStock: true,
    producesOrders: false,
    receivesOrders: true,
  },
]

const ITEM: ReorderItem = {
  kind: 'product',
  id: 'p-1',
  name: 'Cufflinks',
  locations: [
    { locationId: 'a', location: 'Warehouse', quantity: 3, reorderLevel: 4 },
  ],
}

function renderDialog() {
  put.mockReset().mockResolvedValue({ data: {} })
  const client = new QueryClient()
  client.setQueryData(allRowsKey('locations'), listResponse(LOCATIONS))
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const close = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <ReorderLevelsDialog item={ITEM} onOpenChange={close} />
    </QueryClientProvider>,
  )
  return { close, invalidate }
}

describe('ReorderLevelsDialog', () => {
  it('shows each stock location with its saved level', () => {
    renderDialog()
    expect(screen.getByText('Warehouse')).toBeTruthy()
    expect(screen.getByText('Shop')).toBeTruthy()
    const inputs = screen.getAllByRole<HTMLInputElement>('textbox')
    expect(inputs.map((input) => input.value)).toEqual(['4', ''])
  })

  it('refuses to save when nothing changed', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Save Levels' }))
    expect(await screen.findByText(/change at least one/i)).toBeTruthy()
    expect(put).not.toHaveBeenCalled()
  })

  it('saves only the changed level and refreshes stock lists', async () => {
    const { close, invalidate } = renderDialog()
    const [, shop] = screen.getAllByRole<HTMLInputElement>('textbox')
    fireEvent.change(shop, { target: { value: '2' } })
    fireEvent.blur(shop)
    fireEvent.click(screen.getByRole('button', { name: 'Save Levels' }))
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(put).toHaveBeenCalledWith('/products/p-1/reorder-levels', {
      levels: [{ locationId: 'b', reorderLevel: 2 }],
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['products'] })
  })
})
