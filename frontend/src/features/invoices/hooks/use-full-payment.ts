import { useEffect, useRef } from 'react'
import { fillFullPayment } from '../lib/full-payment'
import type { FilledAmounts } from '../lib/full-payment'
import type { InvoiceFormApi, PaymentDraft } from '../types/invoice-form'

/**
 * Keeps the payment at the full amount until staff type their own. Pass `null`
 * when the sale isn't assumed to be paid in full.
 */
export function useFullPayment(
  form: InvoiceFormApi,
  payments: PaymentDraft[],
  payable: number | null,
) {
  const filled = useRef<FilledAmounts>(new Map())
  useEffect(() => {
    const current = form.state.values.payments
    const next = fillFullPayment(current, filled.current, payable)
    filled.current = next.filled
    next.payments.forEach((payment, index) => {
      if (payment.amount === current[index].amount) return
      form.setFieldValue(`payments[${index}].amount`, payment.amount)
    })
  }, [form, payments, payable])
}
