import { useEffect, useState } from 'react'
import {
  addPaymentRow,
  initialPaymentRows,
  removePaymentRow,
  setPaymentAmount,
  summarizePayments,
} from '../lib/split-payments'
import type { PaymentType } from '../types/invoices'

/**
 * The payments being taken in a collect dialog, starting again whenever a
 * different record is opened. `balance` caps what they can add up to.
 */
export function useSplitPayments(
  recordId: string | undefined,
  balance: number,
) {
  const [rows, setRows] = useState(() => initialPaymentRows(balance))

  // Only a new record restarts the entry; a refreshed balance must not
  // overwrite what staff already typed.
  useEffect(() => {
    setRows(initialPaymentRows(balance))
  }, [recordId])

  return {
    rows,
    balance,
    ...summarizePayments(rows, balance),
    add: () => setRows((all) => addPaymentRow(all, balance)),
    remove: (key: string) =>
      setRows((all) => removePaymentRow(all, key, balance)),
    setAmount: (key: string, amount: string) =>
      setRows((all) => setPaymentAmount(all, key, amount, balance)),
    setMethod: (key: string, paymentType: PaymentType) =>
      setRows((all) =>
        all.map((row) => (row.key === key ? { ...row, paymentType } : row)),
      ),
  }
}

export type SplitPayments = ReturnType<typeof useSplitPayments>
