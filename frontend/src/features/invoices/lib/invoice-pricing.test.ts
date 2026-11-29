import { describe, expect, it } from 'vitest'
import {
  computeGiftCardLineTotal,
  computeInvoiceTotals,
  computePrepaidTotal,
  computeOrderLineTotal,
  computeUrgentCharges,
  computeProductLineTotal,
  extractNet,
  extractVat,
  formatVatPercent,
} from './invoice-pricing'
import {
  createEmptyGiftCardLine,
  createEmptyCustomer,
  createEmptyOrder,
  createEmptyProductLine,
} from '../types/invoice-form'

describe('computeOrderLineTotal', () => {
  it('returns the manually entered price', () => {
    const order = { ...createEmptyOrder(), price: 120.5 }
    expect(computeOrderLineTotal(order)).toBe(120.5)
  })

  it('returns 0 when the price is blank', () => {
    const order = { ...createEmptyOrder(), price: '' as const }
    expect(computeOrderLineTotal(order)).toBe(0)
  })

  it('returns 0 when the price is zero or negative', () => {
    const order = { ...createEmptyOrder(), price: -20 }
    expect(computeOrderLineTotal(order)).toBe(0)
  })
})

describe('computeProductLineTotal', () => {
  it('multiplies quantity by unit price', () => {
    const line = { ...createEmptyProductLine(), quantity: 3, unitPrice: 19.5 }
    expect(computeProductLineTotal(line)).toBe(58.5)
  })

  it('returns 0 when either side is blank', () => {
    expect(
      computeProductLineTotal({
        ...createEmptyProductLine(),
        quantity: '' as const,
        unitPrice: 20,
      }),
    ).toBe(0)
    expect(
      computeProductLineTotal({
        ...createEmptyProductLine(),
        quantity: 2,
        unitPrice: '' as const,
      }),
    ).toBe(0)
  })

  it('returns 0 when either side is zero or negative', () => {
    expect(
      computeProductLineTotal({
        ...createEmptyProductLine(),
        quantity: 0,
        unitPrice: 20,
      }),
    ).toBe(0)
    expect(
      computeProductLineTotal({
        ...createEmptyProductLine(),
        quantity: 2,
        unitPrice: -5,
      }),
    ).toBe(0)
  })
})

describe('extractNet / extractVat', () => {
  it('splits a gross figure so net and VAT add back to it', () => {
    expect(extractNet(100, 0.1)).toBe(90.91)
    expect(extractVat(100, 0.1)).toBe(9.09)
    expect(extractNet(100, 0.1) + extractVat(100, 0.1)).toBe(100)
  })
})

describe('computeInvoiceTotals', () => {
  it.each([
    [0, 110, 0],
    [0.1, 100, 10],
    [0.15, 95.65, 14.35],
  ])(
    'extracts rate %s without changing the quoted gross',
    (vatRate, taxable, vat) => {
      const totals = computeInvoiceTotals({
        vatRate,
        orderTotal: 110,
        productTotal: 0,
        giftCardSales: 0,
        discount: 0,
        discountUnit: 'amount',
        redeemed: 0,
        paid: 0,
      })
      expect(totals.total).toBe(110)
      expect(totals.taxable).toBe(taxable)
      expect(totals.vat).toBe(vat)
      expect(totals.taxable + totals.vat).toBe(110)
    },
  )

  it('rounds each order charge before summing across customers', () => {
    const customers = [
      {
        ...createEmptyCustomer(),
        orders: [
          { ...createEmptyOrder(), isUrgent: true, urgentCharge: 0.006 },
        ],
      },
      {
        ...createEmptyCustomer(),
        orders: [
          { ...createEmptyOrder(), isUrgent: true, urgentCharge: 0.006 },
        ],
      },
    ]
    expect(computeUrgentCharges(customers)).toBe(0.02)
  })
  const base = {
    vatRate: 0.1,
    orderTotal: 100,
    productTotal: 100,
    giftCardSales: 0,
    discount: 0,
    discountUnit: 'amount' as const,
    redeemed: 0,
    paid: 0,
  }

  it('charges the gross with VAT extracted, not added', () => {
    const totals = computeInvoiceTotals(base)
    expect(totals.total).toBe(200)
    expect(totals.taxable).toBe(181.82)
    expect(totals.vat).toBe(18.18)
  })

  it('discounts urgency with the merchandise and includes it in VAT and the balance', () => {
    const totals = computeInvoiceTotals({
      ...base,
      orderTotal: 100,
      productTotal: 0,
      discount: 10,
      discountUnit: 'percent',
      urgentCharge: 20,
      giftCardSales: 50,
      redeemed: 10,
      prepaidAmount: 10,
      paid: 30,
    })
    expect(totals.discountAmount).toBe(12)
    expect(totals.taxable).toBe(134.55)
    expect(totals.vat).toBe(13.45)
    expect(totals.total).toBe(158)
    expect(totals.balanceDue).toBe(118)
  })

  it.each(['amount', 'percent'] as const)(
    'clamps %s discounts to merchandise plus urgency',
    (discountUnit) => {
      const totals = computeInvoiceTotals({
        ...base,
        orderTotal: 100,
        productTotal: 0,
        urgentCharge: 20,
        discount: discountUnit === 'percent' ? 500 : 300,
        discountUnit,
      })
      expect(totals.discountAmount).toBe(120)
      expect(totals.total).toBe(0)
    },
  )

  it('takes the discount off the gross before extracting VAT', () => {
    const totals = computeInvoiceTotals({ ...base, discount: 20 })
    expect(totals.total).toBe(180)
    expect(totals.taxable + totals.vat).toBeCloseTo(180, 2)
  })

  it.each(['amount', 'percent'] as const)(
    'clamps %s discounts to the gross subtotal without increasing the charge',
    (discountUnit) => {
      for (const discount of [-20, -0.004, 0]) {
        const totals = computeInvoiceTotals({ ...base, discount, discountUnit })
        expect(totals.discountAmount).toBe(0)
        expect(totals.total).toBe(200)
      }
      const totals = computeInvoiceTotals({
        ...base,
        discount: 300,
        discountUnit,
      })
      expect(totals.discountAmount).toBe(200)
      expect(totals.total).toBe(0)
    },
  )

  it('nets tender off the balance due', () => {
    const totals = computeInvoiceTotals({ ...base, redeemed: 50, paid: 60 })
    expect(totals.balanceDue).toBe(90)
  })

  it.each([
    [0, 100, 10],
    [55, 50, 5],
    [110, 0, 0],
  ])(
    'separates prepaid value %s from all redeemed tender',
    (prepaidAmount, taxable, vat) => {
      const totals = computeInvoiceTotals({
        ...base,
        orderTotal: 110,
        productTotal: 0,
        redeemed: 110,
        prepaidAmount,
      })
      expect(totals.prepaidAmount).toBe(prepaidAmount)
      expect(totals.taxable).toBe(taxable)
      expect(totals.vat).toBe(vat)
      expect(totals.balanceDue).toBe(0)
    },
  )

  it('does not assume an unverified card has prepaid VAT', () => {
    const totals = computeInvoiceTotals({ ...base, redeemed: 200 })
    expect(totals.prepaidAmount).toBe(0)
    expect(totals.vat).toBe(18.18)
  })
})

it('sums prepaid value only from verified card lookups', () => {
  expect(
    computePrepaidTotal([
      { key: 'paid', code: 'GC-1', amount: 55, taxedAtIssue: true },
      { key: 'credit', code: 'GC-2', amount: 55, taxedAtIssue: false },
      { key: 'unknown', code: 'GC-3', amount: 55 },
    ]),
  ).toBe(55)
})

describe('computeGiftCardLineTotal', () => {
  it('sells a card at its face value', () => {
    const line = { ...createEmptyGiftCardLine(), amount: 200 }
    expect(computeGiftCardLineTotal(line)).toBe(200)
  })

  it('returns 0 when the amount is blank or non-positive', () => {
    expect(
      computeGiftCardLineTotal({
        ...createEmptyGiftCardLine(),
        amount: '' as const,
      }),
    ).toBe(0)
    expect(
      computeGiftCardLineTotal({ ...createEmptyGiftCardLine(), amount: 0 }),
    ).toBe(0)
  })
})

it('formats fractional VAT percentages without rounding to whole percent', () => {
  expect(formatVatPercent(0.125)).toBe('12.5')
  expect(formatVatPercent(0.1)).toBe('10')
})

it('adds one delivery charge after discounts and includes it in VAT and balance', () => {
  const totals = computeInvoiceTotals({
    vatRate: 0.1,
    orderTotal: 100,
    productTotal: 0,
    giftCardSales: 0,
    discount: 10,
    discountUnit: 'percent',
    deliveryCharge: 3,
    redeemed: 0,
    paid: 20,
  })
  expect(totals.discountAmount).toBe(10)
  expect(totals.total).toBe(93)
  expect(totals.taxable).toBe(84.55)
  expect(totals.vat).toBe(8.45)
  expect(totals.balanceDue).toBe(73)
})
