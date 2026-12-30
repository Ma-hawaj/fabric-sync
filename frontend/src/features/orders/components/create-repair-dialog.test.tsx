import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '@/lib/api'
import { apiGetMock } from '@/lib/list-fixtures'
import { typeSearchText } from '@/lib/test-events'
import { CreateRepairDialog } from './create-repair-dialog'
import type { OrderDetail } from '../types/orders'

vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  apiClient: { get: vi.fn(), post: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { promise: vi.fn() } }))

const order = {
  id: 'order-1',
  orderNumber: 101,
  invoiceNumber: 51,
  customerName: 'Test customer',
  customerMobile: '39001234',
  material: 'Cotton',
  outcome: 'active',
  status: 'collected',
  collectionMethod: 'pickup',
  receivingLocationId: 'branch-1',
  receivingLocation: 'Manama',
  measurement: {
    id: 'measurement-1',
    readableId: 'C-100-001',
    date: new Date('2026-10-01'),
    type: 'body',
    fit: 'fit',
    chest: 42,
  },
} as OrderDetail

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset()
  vi.mocked(apiClient.post).mockReset()
  vi.mocked(apiClient.post).mockResolvedValue({
    data: { invoiceId: '', invoiceNumber: 1, repairIds: [] },
  })
})

function renderDialog(selectedOrder: OrderDetail = order, seedDetail = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(
    [
      'repair-order-picker',
      [
        { id: 'orderNumber', type: 'number', prefix: 'ORD-' },
        'customerName',
        'customerMobile',
      ],
      '[]',
      '',
      20,
    ],
    {
      pages: [{ data: [selectedOrder], page: 1, pageCount: 1, total: 1 }],
      pageParams: [1],
    },
  )
  if (seedDetail)
    client.setQueryData(['orders', selectedOrder.id], selectedOrder)
  client.setQueryData(['repairs', ''], { data: [] })
  client.setQueryData(['default-location'], {
    defaultLocationId: null,
    defaultLocation: null,
  })
  const onOpenChange = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <CreateRepairDialog onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  )
  return { client, onOpenChange }
}

async function selectOrder() {
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Garment' }), {
    key: 'ArrowDown',
  })
  fireEvent.click(await screen.findByRole('option', { name: /ORD-101/ }))
}

describe('CreateRepairDialog', () => {
  it.each(['101', 'ORD-101', 'ord-101', 'Test customer', '39001234'])(
    'finds and selects an order by %s',
    async (search) => {
      vi.mocked(apiClient.get).mockImplementation(
        apiGetMock({ '/orders': [order] }),
      )
      renderDialog()
      const picker = screen.getByRole<HTMLInputElement>('combobox', {
        name: 'Garment',
      })
      act(() => typeSearchText(picker, search))
      await waitFor(() => expect(apiClient.get).toHaveBeenCalled())
      const [requestUrl] = vi.mocked(apiClient.get).mock.calls[0]
      const params = new URL(String(requestUrl), 'http://localhost')
        .searchParams
      expect(params.get('joinOperator')).toBe('or')
      if (search.toLowerCase().includes('101')) {
        expect(JSON.parse(params.get('filters')!)).toContainEqual({
          id: 'orderNumber',
          value: '101',
          variant: 'number',
          operator: 'eq',
        })
      }
      fireEvent.click(await screen.findByRole('option', { name: /ORD-101/ }))
      expect(screen.getByLabelText('Reason')).toBeTruthy()
    },
  )

  it('requires an order and reason, saves repair details, and refreshes repairs', async () => {
    const { client, onOpenChange } = renderDialog()
    const submit = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Create Repair',
    })
    expect(submit.disabled).toBe(true)
    await selectOrder()
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: '  Shorten sleeves  ' },
    })
    fireEvent.change(screen.getByLabelText(/Charge/), {
      target: { value: '2.50' },
    })
    fireEvent.change(screen.getByLabelText('Notes'), {
      target: { value: '  Customer will collect Friday  ' },
    })
    fireEvent.click(submit)
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(apiClient.post).toHaveBeenCalledWith('/repairs', {
      items: [
        {
          orderId: 'order-1',
          reason: 'Shorten sleeves',
          charge: 2.5,
          notes: 'Customer will collect Friday',
        },
      ],
      amountPaid: 0,
      paymentType: undefined,
      branchId: 'branch-1',
    })
    expect(client.getQueryState(['repairs', ''])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['orders', order.id])?.isInvalidated).toBe(true)
  })

  it('sends the payment taken when the repair is booked in', async () => {
    renderDialog()
    await selectOrder()
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'Shorten sleeves' },
    })
    fireEvent.change(screen.getByLabelText(/^Charge/), {
      target: { value: '10' },
    })
    fireEvent.change(screen.getByLabelText(/^Paid Now/), {
      target: { value: '4' },
    })
    const submit = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Create Repair',
    })
    // A method is required once an amount is entered.
    expect(submit.disabled).toBe(true)
    fireEvent.click(
      document.getElementById('repair-paid-payment-type') as HTMLElement,
    )
    const cash = await screen.findByRole('option', { name: 'Cash' })
    fireEvent.pointerDown(cash, { pointerType: 'mouse' })
    fireEvent.click(cash)
    await waitFor(() => expect(submit.disabled).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(apiClient.post).toHaveBeenCalled())
    expect(apiClient.post).toHaveBeenCalledWith(
      '/repairs',
      expect.objectContaining({
        items: [expect.objectContaining({ orderId: 'order-1', charge: 10 })],
        amountPaid: 4,
        paymentType: 'cash',
      }),
    )
  })

  it('blocks repair creation until the order is collected', async () => {
    renderDialog({ ...order, status: 'ready' })
    await selectOrder()
    expect(screen.getByRole('alert').textContent).toContain(
      'not been collected',
    )
    expect(screen.queryByLabelText('Reason')).toBeNull()
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it.each(['cancelled', 'returned'] as const)(
    'blocks repair creation for a %s order',
    async (outcome) => {
      renderDialog({ ...order, outcome })
      await selectOrder()
      expect(screen.getByRole('alert').textContent).toContain(
        `This order is ${outcome}`,
      )
      expect(screen.queryByLabelText('Reason')).toBeNull()
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Create Repair' })
          .disabled,
      ).toBe(true)
      expect(apiClient.post).not.toHaveBeenCalled()
    },
  )

  it('loads the selected order measurements before allowing a repair', async () => {
    let resolveOrder!: (value: { data: unknown }) => void
    const detail = new Promise<{ data: unknown }>((resolve) => {
      resolveOrder = resolve
    })
    const pickers = apiGetMock({ '/orders': [order] })
    // Only the order-detail request is held back; the pickers still list.
    vi.mocked(apiClient.get).mockImplementation((url: string) =>
      /^\/orders\/[^/?]+$/.test(url) ? detail : pickers(url),
    )
    renderDialog(order, false)
    await selectOrder()
    expect(screen.getByRole('status').textContent).toContain('Loading order')
    expect(screen.queryByLabelText('Reason')).toBeNull()
    resolveOrder({
      data: {
        ...order,
        invoiceDate: '2026-10-01',
        measurement: { ...order.measurement, date: '2026-10-01' },
      },
    })
    await screen.findByLabelText('Reason')
    fireEvent.click(screen.getByRole('radio', { name: 'Update measurements' }))
    expect(screen.getByLabelText<HTMLInputElement>('Chest').value).toBe('42')
  })

  it('allows retrying an order detail failure', async () => {
    vi.mocked(apiClient.get).mockRejectedValueOnce(new Error('Offline'))
    renderDialog(order, false)
    await selectOrder()
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not load this order',
    )
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: {
        ...order,
        invoiceDate: '2026-10-01',
        measurement: { ...order.measurement, date: '2026-10-01' },
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByLabelText('Reason')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('finds a premade item by its invoice and books it against the sale', async () => {
    const item = {
      id: 'item-1',
      invoiceNumber: 12,
      productName: 'Black Bisht',
      quantity: 2,
      available: 1,
      customers: [
        { customerId: 'customer-1', name: 'Ali Hasan', mobileNo: '39001234' },
      ],
      branchId: 'branch-1',
      branchName: 'Manama',
    }
    vi.mocked(apiClient.get).mockImplementation(
      apiGetMock({
        '/orders': [order],
        '/repairs/products': [
          item,
          { ...item, id: 'item-2', productName: 'White Cap', available: 0 },
        ],
      }),
    )
    const { onOpenChange } = renderDialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Premade item' }))
    const picker = screen.getByRole<HTMLInputElement>('combobox', {
      name: 'Garment',
    })
    act(() => typeSearchText(picker, 'INV-12'))
    // The list first holds the unsearched rows, then clears while the search
    // loads, so wait for the search itself before reading options.
    await waitFor(() =>
      expect(
        vi
          .mocked(apiClient.get)
          .mock.calls.some(([url]) =>
            new URL(String(url), 'http://localhost').searchParams
              .get('filters')
              ?.includes('invoiceNumber'),
          ),
      ).toBe(true),
    )
    const none = await screen.findByRole('option', { name: /White Cap/ })
    expect(none.getAttribute('aria-disabled')).toBe('true')
    expect(none.textContent).toContain('None left to repair')
    fireEvent.click(screen.getByRole('option', { name: /Black Bisht/ }))
    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'Shorten' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create Repair' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(apiClient.post).toHaveBeenCalledWith('/repairs', {
      items: [{ productItemId: 'item-1', reason: 'Shorten', charge: 0 }],
      amountPaid: 0,
      paymentType: undefined,
      branchId: 'branch-1',
      customerId: 'customer-1',
    })
  })
})
