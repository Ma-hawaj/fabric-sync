import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { PaymentType } from '../types/invoices'
import type { InvoicePayment } from '../types/invoice-detail'

interface CorrectedPayment {
  /** Null after a removal. */
  payment: InvoicePayment | null
  summary: {
    paymentStatus: string
    amountPaid: number
    balanceDue: number
  }
}

export interface CorrectPaymentInput {
  invoiceId: string
  paymentId: string
  amount: number
  /** Omitted to keep the recorded method (one imported without a method). */
  paymentType?: PaymentType
  /** Omitted to keep the recorded branch. */
  branchId?: string
  reason: string
}

export interface RemovePaymentInput {
  invoiceId: string
  paymentId: string
  reason: string
}

function useInvalidatePayments() {
  const queryClient = useQueryClient()
  // The balance shows on invoice and order screens alike, and the history
  // (under the ['invoices'] prefix) gains the audit entry.
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['invoices'] }),
      queryClient.invalidateQueries({ queryKey: ['orders'] }),
    ])
}

/** A manager's correction of a recorded payment's amount, method or branch. */
export function useCorrectPayment() {
  const invalidate = useInvalidatePayments()
  return useMutation({
    mutationFn: async ({
      invoiceId,
      paymentId,
      ...body
    }: CorrectPaymentInput) => {
      const { data } = await apiClient.patch<CorrectedPayment>(
        `/invoices/${invoiceId}/payments/${paymentId}`,
        body,
      )
      return data
    },
    onSettled: invalidate,
  })
}

/** A manager's removal of a payment recorded by mistake. */
export function useRemovePayment() {
  const invalidate = useInvalidatePayments()
  return useMutation({
    mutationFn: async ({
      invoiceId,
      paymentId,
      reason,
    }: RemovePaymentInput) => {
      const { data } = await apiClient.delete<CorrectedPayment>(
        `/invoices/${invoiceId}/payments/${paymentId}`,
        { data: { reason } },
      )
      return data
    },
    onSettled: invalidate,
  })
}
