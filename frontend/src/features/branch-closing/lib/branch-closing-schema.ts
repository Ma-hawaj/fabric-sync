import { z } from 'zod'
import { compareCounts, formatBhd, isLate, toFils } from './branch-day'
import type {
  BranchDayReport,
  ClosingCounts,
  ExpenseMethod,
} from '../types/branch-closing'

type AmountInput = number | ''

const amount = z
  .union([z.number(), z.literal('')])
  .refine(
    (value): boolean => value !== '',
    'Enter an amount, or zero if there is none.',
  )
  .refine(
    (value) =>
      value === '' ||
      (Number.isFinite(value) &&
        Math.abs(value) <= 99_999_999.999 &&
        Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-4),
    'Enter a BHD amount with at most three decimal places.',
  )
const cash = amount.refine(
  (value) => value === '' || value >= 0,
  'Enter an amount of zero or more.',
)
const notes = z.string().max(2000, 'Keep the notes within 2,000 characters.')
const shortText = z.string().max(200, 'Keep this within 200 characters.')

export const reasonSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, 'Give a reason.')
    .max(1000, 'Keep the reason within 1,000 characters.'),
})

export interface OpeningFormValues {
  amount: AmountInput
  notes: string
}

export function openingSchema(
  carried: BranchDayReport['carriedCash'],
  correcting: boolean,
) {
  return z.object({ amount: cash, notes }).superRefine((value, ctx) => {
    if (value.notes.trim() || value.amount === '') return
    if (correcting) {
      ctx.addIssue({
        code: 'custom',
        path: ['notes'],
        message: 'Say why the opening cash is being corrected.',
      })
    } else if (carried && toFils(carried.amount) !== toFils(value.amount)) {
      ctx.addIssue({
        code: 'custom',
        path: ['notes'],
        message: `The last closing left BHD ${formatBhd(carried.amount)}. Explain the difference.`,
      })
    }
  })
}

export interface ExpenseFormValues {
  amount: AmountInput
  paymentType: ExpenseMethod
  reason: string
  paidTo: string
  reference: string
}

export function createEmptyExpenseForm(): ExpenseFormValues {
  return {
    amount: '',
    paymentType: 'cash',
    reason: '',
    paidTo: '',
    reference: '',
  }
}

export const expenseSchema = z.object({
  amount: amount.refine(
    (value) => value === '' || value > 0,
    'Enter an amount greater than zero.',
  ),
  paymentType: z.enum(['cash', 'benefit', 'card']),
  reason: z
    .string()
    .trim()
    .min(1, 'Say what the expense was for.')
    .max(1000, 'Keep the reason within 1,000 characters.'),
  paidTo: shortText,
  reference: shortText,
})

export interface CountsFormValues {
  cashAdded: AmountInput
  cashRemoved: AmountInput
  removalReference: string
  actualCash: AmountInput
  actualBenefit: AmountInput
  actualCard: AmountInput
  notes: string
}

// The counted totals start blank so nobody closes on a zero they didn't type.
export function createEmptyCountsForm(): CountsFormValues {
  return {
    cashAdded: 0,
    cashRemoved: 0,
    removalReference: '',
    actualCash: '',
    actualBenefit: '',
    actualCard: '',
    notes: '',
  }
}

/** The draft as counts once every amount is entered, else null. */
export function completeCounts(values: CountsFormValues): ClosingCounts | null {
  const { cashAdded, cashRemoved, actualCash, actualBenefit, actualCard } =
    values
  return cashAdded === '' ||
    cashRemoved === '' ||
    actualCash === '' ||
    actualBenefit === '' ||
    actualCard === ''
    ? null
    : {
        ...values,
        cashAdded,
        cashRemoved,
        actualCash,
        actualBenefit,
        actualCard,
      }
}

// The server applies the same rules, against figures it reads again.
export function countsSchema(report: BranchDayReport) {
  return z
    .object({
      cashAdded: cash,
      cashRemoved: cash,
      removalReference: shortText,
      actualCash: cash,
      // Refunds can exceed the day's takings, so these can be negative.
      actualBenefit: amount,
      actualCard: amount,
      notes,
    })
    .superRefine((value, ctx) => {
      const counts = completeCounts(value)
      if (!counts || counts.notes.trim()) return
      const message = !compareCounts(report, counts).matched
        ? 'Explain the difference in the closing notes.'
        : counts.cashAdded > 0
          ? 'Say where the added cash came from.'
          : isLate(report)
            ? 'Explain why this day is being closed late.'
            : null
      if (message) ctx.addIssue({ code: 'custom', path: ['notes'], message })
    })
}
