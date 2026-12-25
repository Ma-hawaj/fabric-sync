import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { InvoiceDetailPage } from './invoice-detail'
import type { InvoiceDetail } from './types/invoice-detail'
import { listResponse } from '@/lib/list-fixtures'
import { CONTEXT } from '@/features/returns/test-fixtures'
import type { ReturnContext } from '@/features/returns/types/returns'
import { STAFF_USER } from '@/features/users/test-fixtures'
import { useAuth } from '@/lib/auth'

const navigateMock = vi.fn()
vi.mock('@/features/notifications/notification-dialog', () => ({
  NotificationDialog: ({
    invoiceId,
    kind,
  }: {
    invoiceId: string | null
    kind: string
  }) =>
    invoiceId ? (
      <p>
        Preview {kind} for {invoiceId}
      </p>
    ) : null,
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  Link: ({
    children,
    to,
    params,
    className,
  }: {
    children: React.ReactNode
    to: string
    params?: Record<string, string>
    className?: string
  }) => (
    <a
      href={Object.entries(params ?? {}).reduce(
        (path, [key, value]) => path.replace(`$${key}`, value),
        to,
      )}
      className={className}
    >
      {children}
    </a>
  ),
}))

const DETAIL: InvoiceDetail = {
  createdBy: null,
  id: 'inv-1',
  invoiceNumber: 42,
  collectionMethod: 'pickup',
  date: '2026-07-28T09:30:00Z',
  targetDate: '2026-08-04',
  createdAt: '2026-07-28T09:30:00Z',
  branchName: 'Manama Main Branch',
  buyer: null,
  paymentStatus: 'partial',
  paymentMethod: 'benefit',
  collected: false,
  orderCount: 1,
  collectedOrderCount: 0,
  lastCollectedAt: null,
  lines: [
    {
      kind: 'order',
      isUrgent: false,
      urgentCharge: 0,
      orderId: 'order-1',
      description: 'Japanese Toray Cotton',
      detail: 'Thobe: Saudi · Collar: Classic',
      customer: { name: 'Ahmed Al-Mansoori', mobileNo: '+973-3311-2233' },
      quantity: 3.5,
      unit: 'm',
      unitPrice: 100,
      lineTotal: 100,
      taxable: true,
    },
    {
      kind: 'gift_card',
      isUrgent: false,
      urgentCharge: 0,
      orderId: null,
      description: 'Gift card GC-2026-A1',
      detail: null,
      customer: null,
      quantity: 1,
      unit: null,
      unitPrice: 200,
      lineTotal: 200,
      taxable: true,
    },
  ],
  redemptions: [],
  hasAdjustments: false,
  payments: [
    {
      id: 'pay-1',
      amount: 60,
      paymentType: 'benefit',
      recordedBy: null,
      paidAt: '2026-07-28T09:35:00Z',
      orderId: null,
    },
  ],
  totals: {
    urgentCharge: 0,
    subtotal: 100,
    discount: 0,
    discountUnit: 'amount',
    discountAmount: 0,
    taxable: 272.73,
    vatRate: 0.1,
    vat: 27.27,
    giftCardSales: 200,
    total: 300,
    giftCardRedeemed: 0,
    amountPaid: 60,
    amountCredited: 0,
    cashRefunded: 0,
    giftCardRefunded: 0,
    netTotal: 300,
    netAmountPaid: 60,
    netGiftCardRedeemed: 0,
    refundDue: 0,
    balanceDue: 240,
  },
}

function renderPage(
  detail: InvoiceDetail | null,
  adjustments: ReturnContext = CONTEXT,
  orders: unknown[] = [],
) {
  const client = new QueryClient()
  client.setQueryData(['users'], [STAFF_USER])
  client.setQueryData(['invoices', 'inv-1', 'returns'], adjustments)
  client.setQueryData(['notifications', 'inv-1'], [])
  client.setQueryData(['order-stages', ''], listResponse([]))
  client.setQueryData(
    ['invoices', 'inv-1', 'history'],
    [
      {
        kind: 'created',
        at: DETAIL.createdAt,
        actor: detail?.createdBy ?? null,
      },
    ],
  )
  client.setQueryData(
    [
      'orders',
      new URLSearchParams({
        filters: JSON.stringify([
          { id: 'invoiceId', value: 'inv-1', variant: 'text', operator: 'eq' },
        ]),
      }).toString(),
    ],
    listResponse(orders),
  )
  if (detail) {
    client.setQueryData(['invoices', detail.id], detail)
  }
  return render(
    <QueryClientProvider client={client}>
      <InvoiceDetailPage invoiceId="inv-1" />
    </QueryClientProvider>,
  )
}

/** Opens the "More actions" menu and returns one of its items. */
async function menuItem(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
  return screen.findByRole('menuitem', { name })
}

describe('InvoiceDetailPage', () => {
  it('resolves invoice creators and payment recorders to staff names', () => {
    renderPage({
      ...DETAIL,
      createdBy: STAFF_USER.id,
      payments: [{ ...DETAIL.payments[0], recordedBy: STAFF_USER.id }],
    })
    expect(
      screen.getByRole('region', { name: 'Activity' }).textContent,
    ).toContain(STAFF_USER.name)
    expect(
      screen.getByRole('list', { name: 'Payments and refunds' }).textContent,
    ).toContain(STAFF_USER.name)
    expect(screen.queryByText(STAFF_USER.id, { exact: true })).toBeNull()
  })

  it('shows an explicit fallback for imported invoices and payments without staff', () => {
    renderPage(DETAIL)
    expect(
      screen.getByRole('region', { name: 'Activity' }).textContent,
    ).toContain('Staff not recorded')
    expect(
      screen.getByRole('list', { name: 'Payments and refunds' }).textContent,
    ).toContain('Staff not recorded')
  })

  it('shows delivery, priority, addresses, and the urgent charge on saved invoices', () => {
    renderPage({
      ...DETAIL,
      lines: [
        { ...DETAIL.lines[0], isUrgent: true, urgentCharge: 10 },
        DETAIL.lines[1],
      ],
      collectionMethod: 'delivery',
      buyer: {
        name: 'Buyer',
        mobileNo: '12345',
        address: 'Building 1, Road 2',
      },
      totals: {
        ...DETAIL.totals,
        urgentCharge: 10,
        total: 310,
        balanceDue: 250,
      },
    })
    expect(screen.getByRole('img', { name: 'Urgent order' })).toBeTruthy()
    expect(screen.getByText(/^Delivery, due/)).toBeTruthy()
    expect(screen.getByText('Building 1, Road 2')).toBeTruthy()
    expect(screen.getByText('Urgent charges (incl. VAT)')).toBeTruthy()
    expect(screen.getByText('+ 10.000 urgent')).toBeTruthy()
  })
  beforeEach(() => {
    navigateMock.mockClear()
  })

  it('opens a separate resend preview without editing the invoice', async () => {
    renderPage(DETAIL)
    expect(screen.queryByText('Preview manual_resend for inv-1')).toBeNull()
    fireEvent.click(await menuItem('Send on WhatsApp'))
    expect(screen.getByText('Preview manual_resend for inv-1')).toBeTruthy()
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('titles the page with the human-readable invoice number', () => {
    renderPage(DETAIL)

    expect(screen.queryByText('Invoice INV-42')).toBeTruthy()
    expect(screen.queryByText(/Manama Main Branch/)).toBeTruthy()
  })

  it('shows where and when the garments are due', () => {
    renderPage(DETAIL)

    expect(
      screen.getByText('Pickup at Manama Main Branch, due Aug 4, 2026'),
    ).toBeTruthy()
  })

  it('lists every line, keeping the design details folded away', () => {
    renderPage(DETAIL)

    expect(screen.getByText('Japanese Toray Cotton')).toBeTruthy()
    expect(screen.getByText('Gift card GC-2026-A1')).toBeTruthy()
    expect(screen.queryByText('Thobe: Saudi · Collar: Classic')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show design details' }))
    expect(screen.getByText('Thobe: Saudi · Collar: Classic')).toBeTruthy()
  })

  it('shows each garment’s order number and production status', () => {
    renderPage(DETAIL, CONTEXT, [
      {
        id: 'order-1',
        orderNumber: 118,
        status: 'pending',
        outcome: 'active',
        currentStage: 'Stitching',
        stages: [{ name: 'Cutting', status: 'done' }],
        invoiceDate: DETAIL.date,
        collectedAt: null,
      },
    ])
    expect(screen.getByText('ORD-118')).toBeTruthy()
    expect(screen.getByText('Stitching')).toBeTruthy()
  })

  it('leads with the balance still owed and folds the VAT breakdown', () => {
    renderPage(DETAIL)

    const card = screen.getByRole('region', { name: 'Balance due' })
    expect(card.textContent).toContain('BHD 240.000')
    const row = (label: string) =>
      within(card).getByText(label).closest('div')!.querySelector('dd')!
        .textContent
    expect(row('Total')).toBe('300.000')
    expect(row('Includes 10% VAT')).toBe('27.270')
    expect(row('Total without VAT')).toBe('272.730')
    expect(row('Gift cards sold')).toBe('200.000')
    const breakdown = within(card)
      .getByText('Price breakdown')
      .closest('details')!
    expect(breakdown.open).toBe(false)
    const payments = within(card).getByRole('list', {
      name: 'Payments and refunds',
    })
    expect(payments.textContent).toContain('benefit')
    expect(payments.textContent).toContain('−60.000')
  })

  it('puts one next step forward as the garments move along', async () => {
    const stage = (values: Partial<InvoiceDetail>) =>
      renderPage({ ...DETAIL, ...values })
    const { unmount } = stage({
      orderCount: 3,
      readinessStatus: 'partially_ready',
      readyOrderCount: 1,
      pendingOrderCount: 2,
    })
    expect(screen.getByText('1 of 3 garments ready')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Mark 2 remaining ready' }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Mark collected' })).toBeNull()
    expect(await menuItem('Mark collected')).toBeTruthy()
    unmount()

    stage({ readinessStatus: 'ready', readyOrderCount: 1 })
    expect(screen.queryByRole('button', { name: /ready$/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mark collected' }))
    expect(
      screen.getByRole('heading', { name: 'Mark Invoice Collected' }),
    ).toBeTruthy()
  })

  it('offers the pickup notice beside the progress once a garment is ready', () => {
    const { unmount } = renderPage({
      ...DETAIL,
      readinessStatus: 'partially_ready',
      readyOrderCount: 1,
      pendingOrderCount: 1,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Notify customer' }))
    expect(screen.getByText('Preview invoice_ready for inv-1')).toBeTruthy()
    unmount()

    renderPage({
      ...DETAIL,
      collectionMethod: 'delivery',
      readinessStatus: 'ready',
    })
    expect(screen.queryByRole('button', { name: 'Notify customer' })).toBeNull()
  })

  it('hides steps the user’s role cannot take', () => {
    vi.mocked(useAuth).mockReturnValue({
      ...useAuth(),
      user: { id: 'p', name: 'P', email: '', roles: ['inventory'] },
    })
    renderPage(DETAIL)
    vi.mocked(useAuth).mockReset()
    expect(screen.queryByRole('button', { name: 'Mark ready' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
  })

  it('offers a pending refund even without external payment entries', () => {
    renderPage(
      {
        ...DETAIL,
        payments: [],
        hasAdjustments: true,
        totals: {
          ...DETAIL.totals,
          total: 100,
          amountPaid: 0,
          giftCardRedeemed: 100,
          amountCredited: 30,
          netTotal: 70,
          netAmountPaid: 0,
          netGiftCardRedeemed: 100,
          refundDue: 30,
          balanceDue: 0,
        },
      },
      {
        ...CONTEXT,
        settlement: {
          ...CONTEXT.settlement,
          amountPaid: 0,
          amountCredited: 30,
          netTotal: 70,
          netAmountPaid: 0,
          netGiftCardRedeemed: 100,
          refundDue: 30,
        },
      },
    )
    const card = screen.getByRole('region', { name: 'Refund due' })
    fireEvent.click(
      within(card).getByRole('button', { name: 'Refund Pending Credit' }),
    )
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Record Refund' })).toBeTruthy()
  })

  it('keeps the original sale and shows credits and refunds that add up to it', () => {
    renderPage(
      {
        ...DETAIL,
        hasAdjustments: true,
        totals: {
          ...DETAIL.totals,
          total: 100,
          amountPaid: 80,
          giftCardRedeemed: 20,
          amountCredited: 30,
          cashRefunded: 10,
          giftCardRefunded: 20,
          netTotal: 70,
          netAmountPaid: 70,
          netGiftCardRedeemed: 0,
          balanceDue: 0,
        },
      },
      {
        ...CONTEXT,
        returns: [
          {
            id: 'return-1',
            reason: 'Garment returned',
            kind: 'return',
            amount: 30,
            createdAt: '2026-07-28T09:00:00Z',
            createdBy: STAFF_USER.id,
            lines: [
              {
                lineId: 'order-1',
                description: 'Japanese Toray Cotton',
                quantity: 1,
                amount: 30,
                restocked: false,
                originalLocationId: null,
                originalLocationName: null,
                restockLocationId: null,
                restockLocationName: null,
              },
            ],
          },
        ],
        refunds: [
          {
            id: 'r2',
            reason: 'Restore original card',
            amount: 20,
            paymentType: 'gift_card',
            giftCardCode: 'GC-1',
            adjustmentId: 'return-1',
            createdAt: '2026-07-28T12:00:00+03:00',
            createdBy: 'staff',
          },
          {
            id: 'r1',
            reason: 'Wrong size',
            amount: 10,
            paymentType: 'cash',
            giftCardCode: null,
            adjustmentId: 'return-1',
            createdAt: '2026-07-28T10:00:00Z',
            createdBy: 'staff',
          },
        ],
      },
    )
    const card = screen.getByRole('region', { name: 'Paid in full' })
    const amount = (label: string) =>
      within(card).getByText(label).parentElement!.querySelector('dd')!
        .textContent
    expect(amount('Total')).toBe('100.000')
    expect(amount('Return credits')).toBe('−30.000')
    expect(amount('After credits')).toBe('70.000')
    expect(amount('Net paid (all methods)')).toBe('70.000')
    const rows = within(
      within(card).getByRole('list', { name: 'Payments and refunds' }),
    ).getAllByRole('listitem')
    expect(rows[0].textContent).toContain('GC-1')
    expect(rows[0].textContent).toContain('+20.000')
    expect(rows[1].textContent).toContain('−60.000')
    expect(rows[2].textContent).toContain('Wrong size')
    expect(rows[2].textContent).toContain('+10.000')
    expect(rows[0].textContent).toContain(STAFF_USER.name)
    expect(rows[2].textContent).toContain(STAFF_USER.name)
    const credits = screen.getByRole('region', {
      name: 'Returns & Cancellations',
    })
    expect(credits.querySelectorAll('article')).toHaveLength(1)
    expect(within(credits).getByText('Garment returned')).toBeTruthy()
    expect(within(credits).queryByText('Wrong size')).toBeNull()
    expect(within(credits).queryByText('Restore original card')).toBeNull()
    expect(within(credits).getByText(STAFF_USER.name)).toBeTruthy()
    expect(
      within(credits)
        .getByRole('link', { name: 'View refund payments' })
        .getAttribute('href'),
    ).toBe('#refund-r2')
    expect(document.getElementById('refund-r2')).toBe(rows[0])
    expect(screen.queryByText('return-1')).toBeNull()
    expect(screen.queryByText(STAFF_USER.id)).toBeNull()
  })

  it.each([
    ['with an advance taken', { collected: false }],
    ['once collected', { collected: true, collectedOrderCount: 1 }],
    [
      'for a retail-only sale',
      { collected: true, orderCount: 0, lines: [DETAIL.lines[1]] },
    ],
  ])('allows editing %s', async (_, values) => {
    renderPage({ ...DETAIL, ...values })
    const edit = await menuItem('Edit invoice')
    expect(edit.hasAttribute('data-disabled')).toBe(false)
    fireEvent.click(edit)
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/invoices/$invoiceId/edit',
      params: { invoiceId: 'inv-1' },
    })
  })

  it('keeps family members sharing a phone visible in the customer summary', () => {
    const first = DETAIL.lines[0]
    const second = {
      ...first,
      orderId: 'order-2',
      customer: { name: 'Omar', mobileNo: first.customer!.mobileNo },
    }
    renderPage({ ...DETAIL, lines: [first, second] })
    expect(screen.getAllByText('Omar')).toHaveLength(2)
    expect(screen.getAllByText('Ahmed Al-Mansoori')).toHaveLength(2)
  })

  it("shows each customer's id in the customer summary", () => {
    const line = DETAIL.lines[0]
    renderPage({
      ...DETAIL,
      lines: [
        { ...line, customer: { ...line.customer!, customerNumber: 23 } },
        {
          ...line,
          orderId: 'order-2',
          customer: { ...line.customer!, customerNumber: 24 },
        },
      ],
    })
    expect(screen.getByText('C-23')).toBeTruthy()
    expect(screen.getByText('C-24')).toBeTruthy()
  })

  it('protects the original sale after a return even when its credit was zero', async () => {
    renderPage({ ...DETAIL, collected: false, hasAdjustments: true })
    const edit = await menuItem('Edit (has returns)')
    expect(edit.hasAttribute('data-disabled')).toBe(true)
  })

  it('waits for the line items rather than rendering an empty invoice', () => {
    renderPage(null)

    expect(screen.queryByText('Loading invoice details...')).toBeTruthy()
    expect(screen.queryByText('Balance due')).toBeNull()
  })

  it("sends a tailoring line to that order's detail page", () => {
    renderPage(DETAIL)

    expect(
      screen
        .getByRole('link', { name: 'Japanese Toray Cotton' })
        .getAttribute('href'),
    ).toBe('/orders/order-1')
  })

  it('does not link a gift card line, which has no order', () => {
    renderPage(DETAIL)

    expect(
      screen.queryByRole('link', { name: 'Gift card GC-2026-A1' }),
    ).toBeNull()
  })
})
