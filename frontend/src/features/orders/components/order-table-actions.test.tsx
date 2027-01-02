import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { apiClient } from '@/lib/api'
import { OrderActionDialogs, useOrderActions } from './order-action-dialogs'
import { OrderTableActions } from './order-table-actions'
import type { Order } from '../types/orders'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children?: ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}))
vi.mock('@/lib/print-document', () => ({
  printHtmlDocument: async (load: () => Promise<string>) => {
    await load()
  },
}))
vi.mock('sonner', () => ({ toast: { promise: vi.fn(), success: vi.fn() } }))

const order = {
  id: 'order-1',
  orderNumber: 7,
  invoiceId: 'invoice-1',
  customerId: 'customer-1',
  customerName: 'Ahmed',
  status: 'pending',
  outcome: 'active',
  collectionMethod: 'pickup',
  invoiceAmountPaid: 0,
  repairs: [],
  stages: ['Cutting', 'Stitching'].map((name, index) => ({
    stageId: name,
    name,
    sortOrder: index,
    requiresDelivery: false,
    applicable: true,
    status: index === 0 ? 'done' : 'pending',
  })),
} as unknown as Order

function Harness({ value }: { value: Order }) {
  const { onAction, open, onClose } = useOrderActions()
  return (
    <>
      <OrderTableActions order={value} onAction={onAction} />
      <OrderActionDialogs open={open} onClose={onClose} />
    </>
  )
}

async function openMenu(overrides: Partial<Order> = {}) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Harness value={{ ...order, ...overrides }} />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
  await screen.findByRole('menu')
}
const item = (name: string) => screen.getByRole('menuitem', { name })
const disabled = (name: string) =>
  item(name).getAttribute('aria-disabled') === 'true'

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset()
  vi.mocked(apiClient.get).mockRejectedValue(new Error('offline'))
  vi.mocked(apiClient.post).mockReset()
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} })
  vi.mocked(apiClient.put).mockReset()
  vi.mocked(apiClient.put).mockResolvedValue({ data: {} })
})

describe('order row actions', () => {
  it('offers production work on an order being made, not repairs', async () => {
    await openMenu()
    expect(disabled('Finish Stitching')).toBe(false)
    expect(disabled('Undo Cutting')).toBe(false)
    expect(disabled('Mark Ready')).toBe(false)
    expect(disabled('Notify Ready for Pickup')).toBe(true)
    expect(disabled('Log Repair')).toBe(true)
    expect(disabled('Cancel Order')).toBe(false)
  })

  it('reopens a ready order through its dialog', async () => {
    await openMenu({ status: 'ready' })
    expect(disabled('Notify Ready for Pickup')).toBe(false)
    fireEvent.click(item('Reopen Production'))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Reason' }), {
      target: { value: 'Loose button' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reopen production' }))
    await vi.waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith('/orders/order-1/reopen', {
        reason: 'Loose button',
      }),
    )
  })

  it('swaps in what a collected order allows', async () => {
    await openMenu({ status: 'collected' })
    expect(disabled('Log Repair')).toBe(false)
    expect(disabled('Return Order')).toBe(false)
    expect(screen.queryByRole('menuitem', { name: 'Cancel Order' })).toBeNull()
    fireEvent.click(item('Undo Collection'))
    expect(
      await screen.findByRole('dialog', { name: 'Undo collection of ORD-7?' }),
    ).toBeTruthy()
  })

  it('allows nothing but viewing and printing on a cancelled order', async () => {
    await openMenu({ outcome: 'cancelled' })
    for (const name of [
      'Finish Stage',
      'Skip Stage',
      'Undo Stage',
      'Move to Stage',
      'Mark Ready',
      'Mark Collected',
      'Log Repair',
      'Cancel Order',
    ])
      expect(disabled(name)).toBe(true)
    expect(disabled('Print Sheet')).toBe(false)
  })

  it('prints through the tracked sheet endpoint', async () => {
    await openMenu()
    fireEvent.click(item('Print Sheet'))
    await vi.waitFor(() => expect(apiClient.post).toHaveBeenCalled())
    expect(vi.mocked(apiClient.post).mock.calls[0].slice(0, 2)).toEqual([
      '/orders/sheets',
      { orderIds: ['order-1'] },
    ])
  })

  it('says a sheet that is due is not needed', async () => {
    await openMenu({ sheetStatus: 'not_printed' })
    expect(disabled('No Sheet Needed')).toBe(false)
    cleanup()
    await openMenu({ sheetStatus: 'printed' })
    expect(disabled('No Sheet Needed')).toBe(true)
    cleanup()

    await openMenu({ sheetStatus: 'changed', sheetVersion: 'v2' })
    fireEvent.click(item('No Reprint Needed'))
    await vi.waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith('/orders/sheet-dismissals', {
        orders: [{ orderNumber: 7, version: 'v2' }],
      }),
    )
  })

  it('asks before moving back, after the menu itself has closed', async () => {
    await openMenu()
    fireEvent.click(item('Move to Stage'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Cutting/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Move Back' }))
    await vi.waitFor(() =>
      expect(apiClient.put).toHaveBeenCalledWith(
        '/orders/order-1/current-stage',
        { stageId: 'Cutting', reopen: true },
      ),
    )
  })

  it('says so when the order to repair can’t be loaded', async () => {
    await openMenu({ status: 'collected' })
    fireEvent.click(item('Log Repair'))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not load this order.',
    )
  })
})
