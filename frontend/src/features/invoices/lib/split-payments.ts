import type { PaymentType } from '../types/invoices'

/** One payment as the collect endpoints take it. */
export interface CollectionPayment {
  amount: number
  paymentType: PaymentType
}

/** One line of the split-payment editor. */
export interface PaymentRow {
  key: string
  amount: string
  paymentType: PaymentType | ''
  /** Staff typed this amount, so it no longer follows the remainder. */
  edited: boolean
}

// Whole cents, so 0.1 + 0.2 is exactly 0.3 when compared with the balance.
const toCents = (amount: number) => Math.round(amount * 100)

/** The amount in cents, 0 for a blank line, or null when it can't be stored. */
function rowCents(row: PaymentRow): number | null {
  if (row.amount.trim() === '') return 0
  const amount = Number(row.amount)
  if (!Number.isFinite(amount) || amount < 0) return null
  return Math.abs(amount * 100 - toCents(amount)) < 1e-6
    ? toCents(amount)
    : null
}

const sumCents = (rows: PaymentRow[]) =>
  rows.reduce((sum, row) => sum + (rowCents(row) ?? 0), 0)

function blankRow(): PaymentRow {
  return {
    key: crypto.randomUUID(),
    amount: '',
    paymentType: '',
    edited: false,
  }
}

/** Gives the last line staff haven't typed into whatever the others leave. */
function fillRemainder(rows: PaymentRow[], balance: number, exceptKey = '') {
  const target = rows
    .filter((row) => !row.edited && row.key !== exceptKey)
    .at(-1)
  if (!target) return rows
  const others = sumCents(rows.filter((row) => row !== target))
  const left = toCents(balance) - others
  return rows.map((row) =>
    row === target
      ? { ...row, amount: left > 0 ? String(left / 100) : '' }
      : row,
  )
}

/** Starts with the whole balance on one line, the usual case. */
export function initialPaymentRows(balance: number): PaymentRow[] {
  return fillRemainder([blankRow()], balance)
}

export function addPaymentRow(rows: PaymentRow[], balance: number) {
  const row = blankRow()
  const left = toCents(balance) - sumCents(rows)
  return [...rows, { ...row, amount: left > 0 ? String(left / 100) : '' }]
}

export function removePaymentRow(
  rows: PaymentRow[],
  key: string,
  balance: number,
) {
  return fillRemainder(
    rows.filter((row) => row.key !== key),
    balance,
  )
}

/** Typing an amount moves the rest of the balance to an untouched line. */
export function setPaymentAmount(
  rows: PaymentRow[],
  key: string,
  amount: string,
  balance: number,
) {
  return fillRemainder(
    rows.map((row) =>
      row.key === key ? { ...row, amount, edited: true } : row,
    ),
    balance,
    key,
  )
}

/** What the lines add up to, and whether they can be submitted. */
export function summarizePayments(rows: PaymentRow[], balance: number) {
  const cents = rows.map(rowCents)
  const total = sumCents(rows)
  const remaining = toCents(balance) - total
  const payments = rows.flatMap((row, index): CollectionPayment[] => {
    const amount = cents[index]
    return amount && row.paymentType
      ? [{ amount: amount / 100, paymentType: row.paymentType }]
      : []
  })
  return {
    payments,
    total: total / 100,
    remaining: remaining / 100,
    invalidKeys: rows
      .filter((_, index) => cents[index] === null)
      .map((row) => row.key),
    // A blank line takes no money; every other needs an amount and a method.
    valid:
      remaining >= 0 &&
      cents.every(
        (amount, index) =>
          amount === 0 || (amount !== null && rows[index].paymentType !== ''),
      ),
  }
}
