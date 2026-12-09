import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { allRowsKey, listResponse } from '@/lib/list-fixtures'
import type { Location } from '@/features/locations/types/location'
import { ReorderLevelsDialog } from './reorder-levels-dialog'
import type { ReorderItem } from './reorder-levels-dialog'

const { put, get } = vi.hoisted(() => ({ put: vi.fn(), get: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: { put, get },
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

  it('shows a retryable error instead of an empty form when locations fail to load', async () => {
    get.mockReset().mockRejectedValue(new Error('offline'))
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <ReorderLevelsDialog item={ITEM} onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    )
    expect(
      await screen.findByText(/could not load the locations/i),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save Levels' })).toBeNull()
    get.mockResolvedValue({ data: listResponse(LOCATIONS) })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(
      await screen.findByRole('button', { name: 'Save Levels' }),
    ).toBeTruthy()
  })

  it('does not let a save from a closed dialog close the next one', async () => {
    let finish: (value: unknown) => void = () => {}
    put.mockReset().mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const client = new QueryClient()
    client.setQueryData(allRowsKey('locations'), listResponse(LOCATIONS))
    const close = vi.fn()
    const view = render(
      <QueryClientProvider client={client}>
        <ReorderLevelsDialog item={ITEM} onOpenChange={close} />
      </QueryClientProvider>,
    )
    const [, shop] = screen.getAllByRole<HTMLInputElement>('textbox')
    fireEvent.change(shop, { target: { value: '2' } })
    fireEvent.blur(shop)
    fireEvent.click(screen.getByRole('button', { name: 'Save Levels' }))
    await waitFor(() => expect(put).toHaveBeenCalled())

    // Staff move on to another item before the first save comes back.
    view.rerender(
      <QueryClientProvider client={client}>
        <ReorderLevelsDialog
          item={{ ...ITEM, id: 'p-2', name: 'Ghutra' }}
          onOpenChange={close}
        />
      </QueryClientProvider>,
    )
    finish({ data: {} })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByText('Ghutra')).toBeTruthy()
  })
})
