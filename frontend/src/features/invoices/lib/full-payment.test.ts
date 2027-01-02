import { describe, expect, it } from 'vitest'
import { fillFullPayment } from './full-payment'
import type { PaymentDraft } from '../types/invoice-form'

const row = (key: string, amount: number | '' = ''): PaymentDraft => ({
  key,
  amount,
  paymentType: '',
})
const amounts = (result: { payments: PaymentDraft[] }) =>
  result.payments.map((payment) => payment.amount)

describe('fillFullPayment', () => {
  it('follows the amount to pay until staff type their own', () => {
    const first = fillFullPayment([row('a')], new Map(), 20)
    expect(amounts(first)).toEqual([20])
    const second = fillFullPayment(first.payments, first.filled, 35.5)
    expect(amounts(second)).toEqual([35.5])
    expect(amounts(fillFullPayment([row('a', 10)], second.filled, 50))).toEqual(
      [10],
    )
  })

  it('leaves an amount staff cleared blank', () => {
    const { filled } = fillFullPayment([row('a')], new Map(), 20)
    expect(amounts(fillFullPayment([row('a')], filled, 20))).toEqual([''])
  })

  it('gives a second payment what the typed one leaves', () => {
    const { filled } = fillFullPayment([row('a')], new Map(), 0.3)
    expect(
      amounts(fillFullPayment([row('a', 0.1), row('b')], filled, 0.3)),
    ).toEqual([0.1, 0.2])
  })

  it('takes back only the amounts it filled', () => {
    const { payments, filled } = fillFullPayment(
      [row('a', 5), row('b')],
      new Map(),
      20,
    )
    expect(amounts(fillFullPayment(payments, filled, null))).toEqual([5, ''])
  })
})
