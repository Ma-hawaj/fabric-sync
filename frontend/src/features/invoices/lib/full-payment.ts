import type { PaymentDraft } from '../types/invoice-form'

/** The amounts filled in for staff, by payment key. */
export type FilledAmounts = ReadonlyMap<string, number>

const toCents = (amount: number) => Math.round(amount * 100)

/**
 * Puts what is left to pay on the last payment staff haven't typed into. An
 * amount that differs from the one filled in was typed (or cleared) by staff,
 * and is left alone. `payable: null` takes the filled amounts back out.
 */
export function fillFullPayment(
  payments: PaymentDraft[],
  filled: FilledAmounts,
  payable: number | null,
): { payments: PaymentDraft[]; filled: FilledAmounts } {
  const untouched = (payment: PaymentDraft) =>
    payment.amount === (filled.get(payment.key) ?? '')

  if (payable === null) {
    return {
      payments: payments.map((payment) =>
        filled.has(payment.key) && untouched(payment)
          ? { ...payment, amount: '' }
          : payment,
      ),
      filled: new Map(),
    }
  }

  const target = payments.filter(untouched).at(-1)
  if (!target) return { payments, filled }
  const others = payments.reduce(
    (sum, payment) =>
      payment === target || payment.amount === ''
        ? sum
        : sum + Math.max(toCents(payment.amount), 0),
    0,
  )
  const left = toCents(payable) - others
  const next = new Map(filled)
  if (left > 0) next.set(target.key, left / 100)
  else next.delete(target.key)
  return {
    payments: payments.map((payment) =>
      payment === target
        ? { ...payment, amount: left > 0 ? left / 100 : '' }
        : payment,
    ),
    filled: next,
  }
}
