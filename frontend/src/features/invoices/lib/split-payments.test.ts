import { describe, expect, it } from 'vitest'
import {
  addPaymentRow,
  initialPaymentRows,
  removePaymentRow,
  setPaymentAmount,
  summarizePayments,
} from './split-payments'
import type { PaymentRow } from './split-payments'

const amounts = (rows: PaymentRow[]) => rows.map((row) => row.amount)

describe('split payments', () => {
  it('moves the rest of the balance to the untouched line, either way round', () => {
    const rows = addPaymentRow(initialPaymentRows(50), 50)
    expect(amounts(rows)).toEqual(['50', ''])
    expect(amounts(setPaymentAmount(rows, rows[0].key, '30', 50))).toEqual([
      '30',
      '20',
    ])
    expect(amounts(setPaymentAmount(rows, rows[1].key, '30', 50))).toEqual([
      '20',
      '30',
    ])
  })

  it('never changes an amount staff typed', () => {
    let rows = addPaymentRow(initialPaymentRows(50), 50)
    rows = setPaymentAmount(rows, rows[0].key, '10', 50)
    rows = setPaymentAmount(rows, rows[1].key, '15', 50)
    expect(amounts(rows)).toEqual(['10', '15'])
    rows = addPaymentRow(rows, 50)
    expect(amounts(rows)).toEqual(['10', '15', '25'])
    rows = removePaymentRow(rows, rows[1].key, 50)
    expect(amounts(rows)).toEqual(['10', '40'])
  })

  it('adds up in whole cents and skips blank lines', () => {
    const row = (amount: string, paymentType: PaymentRow['paymentType']) => ({
      key: amount,
      amount,
      paymentType,
      edited: true,
    })
    const summary = summarizePayments(
      [row('0.1', 'cash'), row('0.2', 'card'), row('', '')],
      0.3,
    )
    expect(summary.valid).toBe(true)
    expect(summary.remaining).toBe(0)
    expect(summary.payments).toEqual([
      { amount: 0.1, paymentType: 'cash' },
      { amount: 0.2, paymentType: 'card' },
    ])
    for (const rows of [
      [row('1', '')],
      [row('1.005', 'cash')],
      [row('-1', 'cash')],
      [row('x', 'cash')],
      [row('6', 'cash'), row('4.01', 'card')],
    ])
      expect(summarizePayments(rows, 10).valid).toBe(false)
  })
})
