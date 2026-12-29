import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CollectInvoiceDialog } from '@/features/invoices/components/collect-invoice-dialog'
import { CollectOrderDialog } from './collect-order-dialog'
import type { ReactElement } from 'react'
import type { Invoice } from '@/features/invoices/types/invoices'
import type { Order } from '../types/orders'

const { collectOrder, collectInvoice } = vi.hoisted(() => ({
  collectOrder: vi.fn().mockResolvedValue({}),
  collectInvoice: vi.fn().mockResolvedValue({}),
}))
vi.mock('../hooks/use-collect-order', () => ({
  useCollectOrder: () => ({ mutateAsync: collectOrder, isPending: false }),
}))
vi.mock('@/features/invoices/hooks/use-collect-invoice', () => ({
  useCollectInvoice: () => ({ mutateAsync: collectInvoice, isPending: false }),
}))
vi.mock('sonner', () => ({ toast: { promise: vi.fn() } }))

const order = {
  id: 'order-1',
  customerName: 'Omar',
  material: 'Cotton',
  invoiceTotalPrice: 50,
  invoiceAmountPaid: 0,
  invoiceGiftCardRedeemed: 0,
  invoiceBalanceDue: 50,
} as Order

const invoice = {
  id: 'invoice-1',
  customers: [{ name: 'Omar', mobileNo: '33112233' }],
  materials: ['Cotton'],
  totalPrice: 50,
  amountCredited: 0,
  giftCardRedeemed: 0,
  amountPaid: 0,
  balanceDue: 50,
  collected: false,
} as unknown as Invoice

function show(dialog: ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      {dialog}
    </QueryClientProvider>,
  )
}

function choose(index: number, name: string) {
  fireEvent.click(screen.getAllByRole('combobox')[index])
  const option = screen.getByRole('option', { name })
  fireEvent.pointerDown(option, { pointerType: 'mouse' })
  fireEvent.click(option)
}
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const confirmButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm Collected' })

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('collecting with several payment methods', () => {
  it('sends one payment per method for an order', () => {
    show(<CollectOrderDialog order={order} onOpenChange={vi.fn()} />)
    choose(0, 'Cash')
    fireEvent.click(screen.getByRole('button', { name: 'Add Payment Method' }))
    type(/^Amount 2/, '20')
    expect(confirmButton().disabled).toBe(true)
    choose(1, 'Card')
    fireEvent.click(confirmButton())
    expect(collectOrder).toHaveBeenCalledWith({
      orderId: 'order-1',
      payments: [
        { amount: 30, paymentType: 'cash' },
        { amount: 20, paymentType: 'card' },
      ],
      branchId: null,
    })
  })

  it('still collects an order with no payment', () => {
    show(<CollectOrderDialog order={order} onOpenChange={vi.fn()} />)
    type(/^Amount/, '')
    fireEvent.click(confirmButton())
    expect(collectOrder).toHaveBeenCalledWith({
      orderId: 'order-1',
      payments: [],
      branchId: null,
    })
  })

  it('needs the whole balance covered to collect an invoice', () => {
    show(<CollectInvoiceDialog invoice={invoice} onOpenChange={vi.fn()} />)
    choose(0, 'Cash')
    type(/^Amount/, '30')
    expect(screen.getByText('Still to pay')).toBeTruthy()
    expect(confirmButton().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Add Payment Method' }))
    choose(1, 'Benefit')
    fireEvent.click(confirmButton())
    expect(collectInvoice).toHaveBeenCalledWith({
      invoiceId: 'invoice-1',
      payments: [
        { amount: 30, paymentType: 'cash' },
        { amount: 20, paymentType: 'benefit' },
      ],
      branchId: null,
    })
  })
})
