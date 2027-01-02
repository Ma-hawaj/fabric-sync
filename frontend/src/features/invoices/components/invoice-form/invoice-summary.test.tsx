import { describe, expect, it, vi } from 'vitest'
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useForm } from '@tanstack/react-form'
import type { Customer } from '@/features/customers/types/customers'
import type { Product } from '@/features/products/types/product'
import { apiGetMock } from '@/lib/list-fixtures'
import { InvoiceSummary } from './invoice-summary'
import {
  createEmptyCustomer,
  createEmptyGiftCardLine,
  createEmptyInvoiceForm,
  createEmptyOrder,
  createEmptyPayment,
  createEmptyProductLine,
  createEmptyRedemption,
} from '../../types/invoice-form'
import type { InvoiceFormValues } from '../../types/invoice-form'
import { CURRENCY } from '@/lib/currency'

const PRODUCTS: Product[] = [
  {
    id: 'prod-1',
    name: 'Silk Scarf',
    sku: 'FB-SLK-01',
    unitPrice: 50,
    isActive: true,
    locations: [],
  },
]

// The summary's receiving-branch and optional-customer pickers query the
// server, so the API layer is mocked to serve in-memory rows instead of
// hitting the network in jsdom. These tests read the summary rows, not the
// picker options, so empty/simple fixtures are enough.
const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: { get: apiGet },
  ApiError: class ApiError extends Error {},
}))

function Harness({
  defaultValues,
  paymentsLocked = false,
}: {
  defaultValues: InvoiceFormValues
  paymentsLocked?: boolean
}) {
  const form = useForm({ defaultValues })
  apiGet.mockImplementation(
    apiGetMock({
      '/customers': [],
      '/locations': [],
    }),
  )
  const customerNames = { current: new Map<string, Customer>() }
  const productNames = {
    current: new Map(PRODUCTS.map((product) => [product.id, product])),
  }
  const client = new QueryClient()
  return (
    <QueryClientProvider client={client}>
      <InvoiceSummary
        form={form as never}
        customerNames={customerNames}
        productNames={productNames}
        paymentsLocked={paymentsLocked}
      />
    </QueryClientProvider>
  )
}

function baseValues(
  overrides: Partial<InvoiceFormValues> = {},
): InvoiceFormValues {
  return {
    ...createEmptyInvoiceForm(),
    expectedVatRate: 0.1,
    targetDate: '2026-07-25',
    customers: [],
    ...overrides,
  }
}

// A product line: `quantity` is a real multiplier here, unlike an order's
// materialAmount.
function productLine(quantity: number, unitPrice: number) {
  return {
    ...createEmptyProductLine(),
    productId: 'prod-1',
    quantity,
    unitPrice,
  }
}

// A customer with a single order line at the given price.
function customerWithOrder(price: number) {
  return {
    ...createEmptyCustomer(),
    orders: [
      { ...createEmptyOrder(), materialId: 'mat-1', materialAmount: 5, price },
    ],
  }
}

// An up-front payment row at the given amount.
function payment(amount: number) {
  return { ...createEmptyPayment(), amount, paymentType: 'cash' as const }
}

// Finds the amount next to a labeled row (e.g. "Subtotal", "Total") rather
// than matching the amount text directly, since a single-order invoice's
// line item and subtotal can render the same amount.
function rowValue(label: string) {
  return screen.getByText(label).closest('div')!.textContent.replace(label, '')
}

// Line prices are gross (VAT included): a 90 order holds 81.82 of net and
// 8.18 of VAT, and the total is the 90 quoted — never 90 plus tax.
describe('InvoiceSummary', () => {
  it('labels the existing-customer picker of an invoice without orders', () => {
    render(<Harness defaultValues={baseValues()} />)
    const customerSection = within(
      screen.getByRole('region', { name: 'Customer' }),
    )
    expect(customerSection.getByLabelText('Existing customer')).toBeTruthy()
  })

  it('starts with one visible blank payment entry', () => {
    render(<Harness defaultValues={baseValues()} />)
    const paymentSection = within(
      screen.getByRole('region', { name: 'Payment' }),
    )

    expect(
      paymentSection.getByLabelText<HTMLInputElement>('Amount').value,
    ).toBe('')
    expect(
      paymentSection.getAllByRole('combobox', { name: /^Method/ }),
    ).toHaveLength(1)
    expect(
      paymentSection.getByRole('combobox', { name: 'Method' }).textContent,
    ).toContain('Method...')
    expect(
      paymentSection.getByRole('button', { name: 'Add Payment' }),
    ).toBeTruthy()
    expect(
      paymentSection.queryByRole('button', { name: 'Record payment' }),
    ).toBeNull()
  })

  it('asks for a collection branch and target date only when there are orders', () => {
    const { unmount } = render(
      <Harness
        defaultValues={baseValues({ products: [productLine(1, 50)] })}
      />,
    )
    expect(screen.queryByLabelText('Collection branch')).toBeNull()
    expect(screen.queryByText(/target date/i)).toBeNull()
    unmount()

    render(
      <Harness
        defaultValues={baseValues({ customers: [customerWithOrder(90)] })}
      />,
    )
    expect(screen.getByLabelText('Collection branch')).toBeTruthy()
    expect(screen.getByText(/target date/i)).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('')
  })

  it('fills in the full amount on a sale without orders until staff change it', async () => {
    render(
      <Harness
        defaultValues={baseValues({ products: [productLine(1, 50)] })}
      />,
    )
    const amount = () => screen.getByLabelText<HTMLInputElement>('Amount')
    await waitFor(() => expect(amount().value).toBe('50'))
    expect(rowValue('Balance due')).toContain('0.00')

    fireEvent.click(screen.getByRole('button', { name: 'Add discount' }))
    fireEvent.change(screen.getByLabelText('Discount'), {
      target: { value: '5' },
    })
    await waitFor(() => expect(amount().value).toBe('45'))

    fireEvent.change(amount(), { target: { value: '30' } })
    expect(amount().value).toBe('30')
    fireEvent.change(screen.getByLabelText('Discount'), {
      target: { value: '10' },
    })
    expect(amount().value).toBe('30')
  })

  it('replaces blank payment fields with a note when nothing is owed', () => {
    const free = {
      products: [productLine(1, 50)],
      discount: 100,
      discountUnit: 'percent' as const,
    }
    const { unmount } = render(<Harness defaultValues={baseValues(free)} />)
    expect(screen.getByText(/no payment needed/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add Payment' })).toBeNull()
    unmount()

    // A payment already typed has to stay visible so it can be cleared.
    render(
      <Harness
        defaultValues={baseValues({ ...free, payments: [payment(5)] })}
      />,
    )
    expect(screen.queryByText(/no payment needed/i)).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('5')
  })

  it('adds and removes extra payments while keeping the last entry', () => {
    render(<Harness defaultValues={baseValues()} />)
    const paymentSection = within(
      screen.getByRole('region', { name: 'Payment' }),
    )
    const addPayment = paymentSection.getByRole('button', {
      name: 'Add Payment',
    })

    fireEvent.change(paymentSection.getByLabelText('Amount'), {
      target: { value: '10' },
    })
    fireEvent.click(addPayment)
    expect(
      paymentSection.getAllByRole('combobox', { name: /^Method/ }),
    ).toHaveLength(2)
    expect(
      paymentSection.getByLabelText<HTMLInputElement>('Amount').value,
    ).toBe('10')
    expect(
      paymentSection.getByLabelText<HTMLInputElement>('Amount 2').value,
    ).toBe('')

    fireEvent.click(
      paymentSection.getByRole('button', { name: 'Remove payment 2' }),
    )
    expect(paymentSection.queryByLabelText('Amount 2')).toBeNull()
    expect(
      paymentSection.getByLabelText<HTMLInputElement>('Amount').value,
    ).toBe('10')
    const removeLast = paymentSection.getByRole('button', {
      name: 'Remove payment 1',
    })
    expect(removeLast.hasAttribute('disabled')).toBe(true)
    fireEvent.click(removeLast)
    expect(
      paymentSection.getByLabelText<HTMLInputElement>('Amount').value,
    ).toBe('10')

    fireEvent.click(addPayment)
    expect(
      paymentSection.getAllByRole('combobox', { name: /^Method/ }),
    ).toHaveLength(2)
    expect(
      paymentSection.getByLabelText<HTMLInputElement>('Amount 2').value,
    ).toBe('')
  })

  it.each([
    [0, '0.00', '0.00'],
    [200, '181.82', '18.18'],
  ] as const)(
    'extracts VAT at issue from %s of gift-card funding',
    /** Cover both zero funding and a VAT-inclusive card without merchandise. */
    (amount, net, vat) => {
      render(
        <Harness
          defaultValues={baseValues({
            giftCards:
              amount > 0 ? [{ ...createEmptyGiftCardLine(), amount }] : [],
          })}
        />,
      )
      expect(rowValue('Total without VAT')).toBe(`${CURRENCY} ${net}`)
      expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} ${vat}`)
      expect(rowValue('Total incl. VAT')).toBe(
        `${CURRENCY} ${amount.toFixed(2)}`,
      )
    },
  )

  it.each([
    [0.15, '15', '14.35', '95.65'],
    [0.125, '12.5', '12.22', '97.78'],
  ] as const)(
    'uses the saved invoice rate %s rather than a new configured rate',
    (rate, percent, vat, withoutVat) => {
      render(
        <Harness
          defaultValues={baseValues({
            expectedVatRate: rate,
            customers: [customerWithOrder(110)],
          })}
        />,
      )
      expect(rowValue(`VAT (${percent}%)`)).toBe(`${CURRENCY} ${vat}`)
      expect(rowValue('Total without VAT')).toBe(`${CURRENCY} ${withoutVat}`)
      expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 110.00`)
    },
  )

  it('shows order urgency totals without an invoice priority control', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [
            {
              ...customerWithOrder(100),
              orders: [
                {
                  ...createEmptyOrder(),
                  price: 100,
                  isUrgent: true,
                  urgentCharge: 10,
                },
              ],
            },
          ],
          collectionMethod: 'delivery',
        })}
      />,
    )
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 100.00`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 110.00`)
    expect(
      screen
        .getByRole('radio', { name: 'Delivery' })
        .getAttribute('aria-checked'),
    ).toBe('true')
    expect(rowValue('Urgent charges (incl. VAT)')).toBe(`${CURRENCY} 10.00`)
    expect(screen.getByText(`+ ${CURRENCY} 10.00 urgent charge`)).toBeTruthy()
    expect(screen.getByLabelText('Target Date (required)')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Regular' })).toBeNull()
    expect(screen.queryByRole('radio', { name: 'Urgent' })).toBeNull()
  })
  it('sums different urgency charges for multiple orders and excludes products and gift cards', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [
            {
              ...customerWithOrder(100),
              orders: [
                {
                  ...createEmptyOrder(),
                  price: 100,
                  isUrgent: true,
                  urgentCharge: 10,
                },
              ],
            },
            {
              ...customerWithOrder(100),
              orders: [
                {
                  ...createEmptyOrder(),
                  price: 100,
                  isUrgent: true,
                  urgentCharge: 20,
                },
              ],
            },
          ],
          products: [productLine(1, 50)],
          giftCards: [{ ...createEmptyGiftCardLine(), amount: 25 }],
          discount: 10,
          discountUnit: 'percent',
        })}
      />,
    )
    expect(rowValue('Urgent charges (incl. VAT)')).toBe(`${CURRENCY} 30.00`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 280.00`)
  })
  it('extracts VAT from order line items instead of adding it', () => {
    render(
      <Harness
        defaultValues={baseValues({ customers: [customerWithOrder(90)] })}
      />,
    )

    const breakdown = screen.getByText('Price breakdown').closest('details')!
    expect(breakdown.open).toBe(false)
    fireEvent.click(screen.getByText('Price breakdown'))
    expect(breakdown.open).toBe(true)
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 81.82`)
    expect(rowValue('Subtotal (incl. VAT)')).toBe(`${CURRENCY} 90.00`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 8.18`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 90.00`)
  })

  it('applies a flat CURRENCY discount to the gross before extracting VAT', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [customerWithOrder(90)],
          discount: 10,
          discountUnit: 'amount',
        })}
      />,
    )

    // gross = 90 - 10 = 80, net 72.73, vat 7.27, total 80
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 72.73`)
    expect(rowValue('Discount applied')).toBe(`−${CURRENCY} 10.00`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 7.27`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 80.00`)
  })

  it('applies a percentage discount to the gross before extracting VAT', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [customerWithOrder(90)],
          discount: 10,
          discountUnit: 'percent',
        })}
      />,
    )

    // gross = 90 - 9 = 81, net 73.64, vat 7.36, total 81
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 73.64`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 7.36`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 81.00`)
  })

  it('computes balance due as total minus payments, never negative', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [customerWithOrder(90)], // total 90.00
          payments: [payment(200)],
        })}
      />,
    )

    expect(rowValue('Balance due')).toBe(`${CURRENCY} 0.00`)
  })

  it('updates the discount amount live as the input changes', () => {
    render(
      <Harness
        defaultValues={baseValues({ customers: [customerWithOrder(90)] })}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add discount' }))
    fireEvent.change(screen.getByLabelText('Discount'), {
      target: { value: '20' },
    })

    // gross = 70, net 63.64, vat 6.36, total 70
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 63.64`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 6.36`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 70.00`)
  })

  it('multiplies a product line out and shares the gross subtotal', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [customerWithOrder(90)],
          products: [productLine(3, 20)],
        })}
      />,
    )

    // 90 + (3 × 20) = 150 gross, net 136.36, vat 13.64
    expect(rowValue('Subtotal (incl. VAT)')).toBe(`${CURRENCY} 150.00`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 13.64`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 150.00`)
  })

  it('taxes a gift card sale at issue alongside merchandise', () => {
    render(
      <Harness
        defaultValues={baseValues({
          products: [productLine(1, 100)],
          giftCards: [
            { ...createEmptyGiftCardLine(), code: 'GC-1', amount: 200 },
          ],
        })}
      />,
    )

    // The card and merchandise both include VAT.
    expect(rowValue('Subtotal (incl. VAT)')).toBe(`${CURRENCY} 100.00`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 27.27`)
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 272.73`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 300.00`)
  })

  it('keeps a percentage discount off gift card sales', () => {
    render(
      <Harness
        defaultValues={baseValues({
          products: [productLine(1, 100)],
          giftCards: [
            { ...createEmptyGiftCardLine(), code: 'GC-1', amount: 200 },
          ],
          discount: 10,
          discountUnit: 'percent',
        })}
      />,
    )

    // 10% comes off the 100 of gross goods only: 90, plus 200
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 26.36`)
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 263.64`)
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 290.00`)
  })

  it('nets tender off the balance due without changing the total', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [customerWithOrder(90)], // total 90.00
          redemptions: [
            {
              ...createEmptyRedemption(),
              code: 'GC-1',
              amount: 50,
              taxedAtIssue: true,
            },
          ],
          payments: [payment(20)],
        })}
      />,
    )

    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 90.00`)
    expect(rowValue('Total excluding new VAT')).toBe(`${CURRENCY} 86.36`)
    expect(rowValue('Gift-card value already taxed')).toBe(`${CURRENCY} 50.00`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 3.64`)
    expect(rowValue('Gift Card Redeemed')).toBe(`−${CURRENCY} 50.00`)
    // 90 - 50 - 20 = 20
    expect(rowValue('Balance due')).toBe(`${CURRENCY} 20.00`)
  })

  it('keeps VAT on a purchase fully covered by uninvoiced credit', () => {
    render(
      <Harness
        defaultValues={baseValues({
          products: [productLine(1, 110)],
          redemptions: [
            {
              ...createEmptyRedemption(),
              code: 'GC-1',
              amount: 110,
              taxedAtIssue: false,
            },
          ],
        })}
      />,
    )
    expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 110.00`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 10.00`)
    expect(rowValue('Total without VAT')).toBe(`${CURRENCY} 100.00`)
    expect(rowValue('Balance due')).toBe(`${CURRENCY} 0.00`)
    expect(screen.queryByText('Gift-card value already taxed')).toBeNull()
  })

  it('excludes only paid-card value when both cards cover the same purchase', () => {
    render(
      <Harness
        defaultValues={baseValues({
          products: [productLine(1, 132)],
          redemptions: [
            {
              ...createEmptyRedemption(),
              code: 'GC-1',
              amount: 55,
              taxedAtIssue: true,
            },
            {
              ...createEmptyRedemption(),
              code: 'GC-2',
              amount: 55,
              taxedAtIssue: false,
            },
          ],
        })}
      />,
    )
    expect(rowValue('Gift-card value already taxed')).toBe(`${CURRENCY} 55.00`)
    expect(rowValue('Taxable amount')).toBe(`${CURRENCY} 70.00`)
    expect(rowValue('VAT (10%)')).toBe(`${CURRENCY} 7.00`)
    // The rest is assumed to be paid on the spot.
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('22')
    expect(rowValue('Balance due')).toBe(`${CURRENCY} 0.00`)
  })

  it('never redeems more than the invoice total', () => {
    render(
      <Harness
        defaultValues={baseValues({
          customers: [customerWithOrder(90)], // total 90.00
          redemptions: [
            { ...createEmptyRedemption(), code: 'GC-1', amount: 500 },
          ],
        })}
      />,
    )

    expect(rowValue('Gift Card Redeemed')).toBe(`−${CURRENCY} 90.00`)
    expect(rowValue('Balance due')).toBe(`${CURRENCY} 0.00`)
  })

  it('locks payments to read-only on edit but still counts them', () => {
    render(
      <Harness
        paymentsLocked
        defaultValues={baseValues({
          customers: [customerWithOrder(90)], // total 90.00
          payments: [payment(20)],
        })}
      />,
    )

    // Taken money still nets off the balance…
    expect(rowValue('Balance due')).toBe(`${CURRENCY} 70.00`)
    // …but there is no amount input or add button to change it with.
    expect(screen.queryByLabelText('Amount')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add Payment' })).toBeNull()
    expect(screen.queryByText('Cash')).toBeTruthy()
  })
})

it('includes direct material sales in the summary and VAT total', () => {
  render(
    <Harness
      defaultValues={baseValues({
        materials: [
          {
            key: 'm',
            materialId: 'mat-1',
            branchId: 'loc-1',
            quantity: 2.5,
            lineTotal: 27.5,
          },
        ],
      })}
    />,
  )
  expect(screen.getByText('Material 1')).toBeTruthy()
  expect(screen.getByText(`${CURRENCY} 2.50`)).toBeTruthy()
  expect(screen.getAllByText(`${CURRENCY} 27.50`).length).toBeGreaterThan(0)
})

it('adds the configured delivery fee and removes it when switching to pickup', () => {
  render(
    <Harness
      defaultValues={baseValues({
        customers: [customerWithOrder(100)],
        deliveryCharge: 3,
      })}
    />,
  )
  expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 100.00`)
  fireEvent.click(screen.getByRole('radio', { name: 'Delivery' }))
  expect(rowValue('Delivery charge (incl. VAT)')).toBe(`${CURRENCY} 3.00`)
  expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 103.00`)
  fireEvent.click(screen.getByRole('radio', { name: 'Pickup' }))
  expect(screen.queryByText('Delivery charge (incl. VAT)')).toBeNull()
  expect(rowValue('Total incl. VAT')).toBe(`${CURRENCY} 100.00`)
})
