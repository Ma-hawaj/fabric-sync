import { z } from 'zod'
import type { NumberInput, PaymentType } from '../types/invoice-form'
import type { InvoicePayment } from '../types/invoice-detail'

export type PaymentCorrectionMode = 'edit' | 'remove'

export interface CorrectPaymentFormValues {
  amount: NumberInput
  paymentType: PaymentType | ''
  branchId: string
  reason: string
}

export function createCorrectPaymentForm(
  payment: Pick<InvoicePayment, 'amount' | 'paymentType' | 'branchId'>,
): CorrectPaymentFormValues {
  return {
    amount: payment.amount,
    paymentType: payment.paymentType ?? '',
    branchId: payment.branchId ?? '',
    reason: '',
  }
}

// `maxAmount` is what the payment can grow to without overpaying the invoice
// (its current amount plus the balance still due). The backend enforces the
// same rule, so this is the early, inline refusal.
export function correctPaymentSchema(
  mode: PaymentCorrectionMode,
  original: Pick<InvoicePayment, 'amount' | 'paymentType' | 'branchId'>,
  maxAmount: number,
) {
  return z
    .object({
      amount: z.union([z.number(), z.literal('')]),
      paymentType: z.string(),
      branchId: z.string(),
      reason: z.string(),
    })
    .superRefine((value, ctx) => {
      const reason = value.reason.trim()
      if (!reason) {
        ctx.addIssue({
          code: 'custom',
          message: 'Give a reason for the change.',
          path: ['reason'],
        })
      } else if (reason.length > 1000) {
        ctx.addIssue({
          code: 'custom',
          message: 'Keep the reason under 1000 characters.',
          path: ['reason'],
        })
      }
      if (mode === 'remove') return

      if (value.amount === '') {
        ctx.addIssue({
          code: 'custom',
          message: 'Enter an amount.',
          path: ['amount'],
        })
      } else if (value.amount <= 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'Enter an amount greater than zero.',
          path: ['amount'],
        })
      } else if (value.amount - maxAmount > 1e-9) {
        ctx.addIssue({
          code: 'custom',
          message: 'More than the invoice’s total.',
          path: ['amount'],
        })
      }
      // A payment recorded without a method (old imports) may keep it unknown
      // while its amount is fixed; a known method can't be cleared.
      if (!value.paymentType && original.paymentType) {
        ctx.addIssue({
          code: 'custom',
          message: 'Pick a payment method.',
          path: ['paymentType'],
        })
      }
      if (
        value.amount !== '' &&
        Math.abs(value.amount - original.amount) < 1e-9 &&
        value.paymentType === (original.paymentType ?? '') &&
        value.branchId === (original.branchId ?? '')
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Change the amount, the method or the branch.',
          path: ['amount'],
        })
      }
    })
}
