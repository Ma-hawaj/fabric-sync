import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrderSheetDialogs } from './order-sheet-dialogs'
import {
  ask,
  confirmWithoutSheet,
  needsSheet,
  nextToPrint,
  offerInvoiceSheets,
  printOrderSheets,
} from '../lib/order-sheets'
import type { Order } from '../types/orders'

const { get, post, print } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  print: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ apiClient: { get, post } }))
vi.mock('@/lib/print-document', () => ({
  printHtmlDocument: async (load: () => Promise<string>) => {
    print(await load())
  },
}))
vi.mock('sonner', () => ({
  toast: {
    promise: (pending: Promise<unknown>) => void pending.catch(() => {}),
  },
}))

const order = {
  id: 'order-7',
  orderNumber: 7,
  invoiceNumber: 3,
  status: 'pending',
  outcome: 'active',
  sheetStatus: 'not_printed',
} as Order

const printed = [
  { orderNumber: 7, version: 'a' },
  { orderNumber: 8, version: 'b' },
]

beforeEach(() => {
  ask(null)
  get.mockReset()
  print.mockReset()
  post.mockReset()
  post.mockImplementation((url: string) =>
    Promise.resolve({
      data: url === '/orders/sheets' ? { html: '<p/>', orders: printed } : '',
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OrderSheetDialogs />
    </QueryClientProvider>,
  )
})

const click = async (name: string) =>
  fireEvent.click(await screen.findByRole('button', { name }))

const recorded = () =>
  post.mock.calls.filter(([url]) => url === '/orders/sheet-prints')

describe('printing order sheets', () => {
  it('records every order on the sheets, once staff confirm', async () => {
    await printOrderSheets(['order-7'])
    expect(print).toHaveBeenCalledWith('<p/>')
    expect(await screen.findByText(/ORD-7, ORD-8/)).toBeTruthy()
    expect(recorded()).toEqual([])

    await click('Yes, Printed')
    await waitFor(() =>
      expect(recorded()).toEqual([
        ['/orders/sheet-prints', { orders: printed }],
      ]),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('records nothing when the sheets did not print', async () => {
    await printOrderSheets(['order-7'])
    await click('No, Not Printed')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(recorded()).toEqual([])
  })

  it('keeps asking when the answer could not be saved', async () => {
    await printOrderSheets(['order-7'])
    post.mockRejectedValue(new Error('offline'))
    await click('Yes, Printed')
    await waitFor(() => expect(recorded()).toHaveLength(1))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

describe('moving an order on without its sheet', () => {
  it('asks only for an order in production with a missing or old sheet', () => {
    expect(needsSheet(order)).toBe(true)
    expect(needsSheet({ ...order, sheetStatus: 'changed' })).toBe(true)
    expect(needsSheet({ ...order, sheetStatus: 'printed' })).toBe(false)
    expect(needsSheet({ ...order, status: 'ready' })).toBe(false)
    expect(needsSheet({ ...order, outcome: 'cancelled' })).toBe(false)
  })

  it('goes on when staff continue anyway', async () => {
    const answer = confirmWithoutSheet(order)
    await click('Continue Anyway')
    expect(await answer).toBe(true)
  })

  it('stops when staff cancel', async () => {
    const answer = confirmWithoutSheet({ ...order, sheetStatus: 'changed' })
    expect(
      await screen.findByText('ORD-7 changed after its sheet was printed'),
    ).toBeTruthy()
    await click('Cancel')
    expect(await answer).toBe(false)
  })

  it('stops to print the sheet instead', async () => {
    const answer = confirmWithoutSheet(order)
    await click('Print Now')
    expect(await answer).toBe(false)
    expect(
      await screen.findByText('Did the sheets print correctly?'),
    ).toBeTruthy()
  })
})

describe('the print queue', () => {
  it('offers a saved invoice its unprinted sheets', async () => {
    get.mockResolvedValue({ data: { data: [order] } })
    await offerInvoiceSheets('invoice-3')
    const filters = new URLSearchParams(
      (get.mock.calls[0][0] as string).split('?')[1],
    ).get('filters')
    expect(filters).toContain('"id":"invoiceId","value":"invoice-3"')
    expect(filters).toContain('"value":["not_printed","changed"]')
    await click('Print Sheets')
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/orders/sheets', {
        orderIds: ['order-7'],
      }),
    )
  })

  it('stays quiet when a saved invoice has nothing to print', async () => {
    get.mockResolvedValue({ data: { data: [] } })
    await offerInvoiceSheets('invoice-3')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('takes urgent orders first', async () => {
    get.mockResolvedValue({ data: { data: [order] } })
    expect(await nextToPrint()).toEqual(['order-7'])
    const sort = new URLSearchParams(
      (get.mock.calls[0][0] as string).split('?')[1],
    ).get('sort')
    expect(sort).toBe(
      '[{"id":"isUrgent","desc":true},{"id":"targetDate","desc":false}]',
    )
  })
})
