import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrderSheetDialogs } from './order-sheet-dialogs'
import {
  closeQuestion,
  confirmWithoutSheet,
  currentQuestion,
  needsSheet,
  nextToPrint,
  offerInvoiceSheets,
  printOrderSheets,
} from '../lib/order-sheets'
import { PrintQueueButton } from './sheet-status'
import type { Order } from '../types/orders'

const { get, post, print, info, failed } = vi.hoisted(() => ({
  info: vi.fn(),
  failed: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  print: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  apiClient: { get, post },
  ApiError: class ApiError extends Error {},
}))
vi.mock('@/lib/print-document', () => ({
  printHtmlDocument: async (load: () => Promise<string>) => {
    print(await load())
  },
}))
vi.mock('@/components/permission-guard', () => ({
  PermissionGuard: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/hooks/use-preset-counts', () => ({
  usePresetCounts: () => ({ 'to-print': 2 }),
}))
vi.mock('sonner', () => ({
  toast: {
    loading: () => 'toast',
    success: vi.fn(),
    info,
    error: failed,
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
  sheetVersion: 'v2',
} as Order

const printed = [
  { orderNumber: 7, version: 'a' },
  { orderNumber: 8, version: 'b' },
]

beforeEach(() => {
  for (let open = currentQuestion(); open; open = currentQuestion()) {
    closeQuestion(open)
  }
  get.mockReset()
  get.mockResolvedValue({ data: { data: [order] } })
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

const dismissed = () =>
  post.mock.calls.filter(([url]) => url === '/orders/sheet-dismissals')

const recorded = () =>
  post.mock.calls.filter(([url]) => url === '/orders/sheet-prints')

describe('printing order sheets', () => {
  it('records every order on the sheets, once staff confirm', async () => {
    await printOrderSheets([order])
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
    await printOrderSheets([order])
    await click('No, Not Printed')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(recorded()).toEqual([])
  })

  it('confirms overlapping prints one after the other', async () => {
    await Promise.all([
      printOrderSheets([order]),
      printOrderSheets([{ id: 'order-9', orderNumber: 9 }]),
    ])
    await click('Yes, Printed')
    await waitFor(() => expect(recorded()).toHaveLength(1))
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Yes, Printed' })
          .hasAttribute('disabled'),
      ).toBe(false),
    )
    await click('Yes, Printed')
    await waitFor(() => expect(recorded()).toHaveLength(2))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('prints the same orders again, under the ids an edit gave them', async () => {
    get.mockResolvedValueOnce({ data: { data: [order] } })
    get.mockResolvedValue({ data: { data: [{ ...order, id: 'rebuilt-7' }] } })
    await printOrderSheets(nextToPrint)
    await click('Print Again')
    await waitFor(() => expect(print).toHaveBeenCalledTimes(2))
    // Looked up by number, not taken from the front of the queue.
    const lookup = new URLSearchParams(
      (get.mock.calls[1][0] as string).split('?')[1],
    )
    expect(lookup.get('filters')).toBe(
      '[{"id":"orderNumber","value":"7","variant":"number","operator":"eq"}]',
    )
    expect(lookup.get('joinOperator')).toBe('or')
    const asked = post.mock.calls.filter(([url]) => url === '/orders/sheets')
    expect(asked.map(([, body]) => body)).toEqual([
      { orderIds: ['order-7'] },
      { orderIds: ['rebuilt-7'] },
    ])
  })

  it('keeps the question when printing again fails', async () => {
    await printOrderSheets([order])
    const first = currentQuestion()
    post.mockRejectedValueOnce(new Error('offline'))
    await click('Print Again')
    const again = () => screen.getByRole('button', { name: 'Print Again' })
    expect(again().hasAttribute('disabled')).toBe(true)
    await waitFor(() => expect(again().hasAttribute('disabled')).toBe(false))
    expect(currentQuestion()).toBe(first)

    await click('Print Again')
    await waitFor(() => expect(currentQuestion()).not.toBe(first))
    await click('Yes, Printed')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(recorded()).toHaveLength(1)
  })

  it('keeps asking when the answer could not be saved', async () => {
    await printOrderSheets([order])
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
    expect(needsSheet({ ...order, sheetStatus: 'dismissed' })).toBe(false)
    expect(needsSheet({ ...order, sheetStatus: 'not_needed' })).toBe(false)
    expect(needsSheet({ ...order, status: 'ready' })).toBe(false)
    expect(needsSheet({ ...order, outcome: 'cancelled' })).toBe(false)
  })

  it('goes on when staff continue anyway', async () => {
    const answer = confirmWithoutSheet(order)
    await click('Continue Anyway')
    expect(await answer).toBe(true)
  })

  it('goes on once the reprint is dismissed, and not before', async () => {
    const answer = confirmWithoutSheet({ ...order, sheetStatus: 'changed' })
    const first = currentQuestion()
    post.mockRejectedValueOnce(new Error('offline'))
    await click('No Reprint Needed')
    const again = () =>
      screen.getByRole('button', { name: 'No Reprint Needed' })
    await waitFor(() => expect(dismissed()).toHaveLength(1))
    await waitFor(() => expect(again().hasAttribute('disabled')).toBe(false))
    expect(currentQuestion()).toBe(first)

    await click('No Reprint Needed')
    expect(await answer).toBe(true)
    expect(dismissed()[1][1]).toEqual({
      orders: [{ orderNumber: 7, version: 'v2' }],
    })
    expect(recorded()).toEqual([])
  })

  it('goes on once an order never printed needs no sheet', async () => {
    const answer = confirmWithoutSheet(order)
    await click('No Sheet Needed')
    expect(await answer).toBe(true)
    expect(dismissed()).toHaveLength(1)
    expect(recorded()).toEqual([])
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
  it('offers to replace the printed sheets an invoice edit outdated', async () => {
    get.mockResolvedValue({ data: { data: [order] } })
    await offerInvoiceSheets('invoice-3')
    const filters = new URLSearchParams(
      (get.mock.calls[0][0] as string).split('?')[1],
    ).get('filters')
    expect(filters).toContain('"id":"invoiceId","value":"invoice-3"')
    expect(filters).toContain('"value":["changed"]')
    await click('Print Again')
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/orders/sheets', {
        orderIds: ['order-7'],
      }),
    )
  })

  it('lets staff dismiss the reprint after an edit', async () => {
    const first = { ...order, sheetStatus: 'changed' }
    const second = { ...first, orderNumber: 8, sheetVersion: 'v3' }
    get.mockResolvedValue({ data: { data: [first, second] } })
    await offerInvoiceSheets('invoice-3')
    await click('No Reprint Needed')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(dismissed().map(([, body]) => body)).toEqual([
      {
        orders: [
          { orderNumber: 7, version: 'v2' },
          { orderNumber: 8, version: 'v3' },
        ],
      },
    ])
    expect(print).not.toHaveBeenCalled()
  })

  it('stays quiet when an edited invoice has nothing to print', async () => {
    get.mockResolvedValue({ data: { data: [] } })
    await offerInvoiceSheets('invoice-3')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says so when someone else already printed the queue', async () => {
    const client = new QueryClient()
    const refresh = vi.spyOn(client, 'invalidateQueries')
    render(
      <QueryClientProvider client={client}>
        <PrintQueueButton today={new Date()} />
      </QueryClientProvider>,
    )
    get.mockResolvedValue({ data: { data: [] } })
    await click('Print 2 Waiting')
    await waitFor(() =>
      expect(info).toHaveBeenCalledWith('Every order sheet has been printed.', {
        id: 'toast',
      }),
    )
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['orders'] })
    expect(failed).not.toHaveBeenCalled()
  })

  it('takes urgent orders first', async () => {
    get.mockResolvedValue({ data: { data: [order] } })
    expect(await nextToPrint()).toEqual([order])
    const sort = new URLSearchParams(
      (get.mock.calls[0][0] as string).split('?')[1],
    ).get('sort')
    expect(sort).toBe(
      '[{"id":"isUrgent","desc":true},{"id":"targetDate","desc":false}]',
    )
  })
})
