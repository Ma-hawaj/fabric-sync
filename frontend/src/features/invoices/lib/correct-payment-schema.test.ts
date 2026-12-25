import { describe, expect, it } from 'vitest'
import {
  correctPaymentSchema,
  createCorrectPaymentForm,
} from './correct-payment-schema'

const payment = {
  amount: 50,
  paymentType: 'cash' as const,
  branchId: 'branch-1',
}

function issues(
  mode: 'edit' | 'remove',
  values: Partial<ReturnType<typeof createCorrectPaymentForm>>,
  maxAmount = 100,
) {
  const result = correctPaymentSchema(mode, payment, maxAmount).safeParse({
    ...createCorrectPaymentForm(payment),
    ...values,
  })
  return result.success ? [] : result.error.issues
}

describe('correctPaymentSchema', () => {
  it('starts from the payment as recorded', () => {
    expect(createCorrectPaymentForm(payment)).toEqual({
      amount: 50,
      paymentType: 'cash',
      branchId: 'branch-1',
      reason: '',
    })
  })

  it('requires a reason', () => {
    const [issue] = issues('remove', { reason: '  ' })
    expect(issue.message).toMatch(/give a reason/i)
    expect(issue.path).toEqual(['reason'])
  })

  it('accepts a removal with only a reason', () => {
    expect(issues('remove', { reason: 'Recorded twice' })).toEqual([])
  })

  it('requires the correction to change something', () => {
    const [issue] = issues('edit', { reason: 'Typo' })
    expect(issue.message).toMatch(
      /change the amount, the method or the branch/i,
    )
    expect(issue.path).toEqual(['amount'])
    expect(issues('edit', { reason: 'Typo', paymentType: 'card' })).toEqual([])
  })

  it('refuses an amount that would overpay the invoice', () => {
    const [issue] = issues('edit', { reason: 'Typo', amount: 120 })
    expect(issue.message).toMatch(/more than the invoice/i)
    expect(issue.path).toEqual(['amount'])
  })

  it('fixes the amount of a payment recorded without a method', () => {
    const unknown = { amount: 50, paymentType: null }
    const parse = (values: object) =>
      correctPaymentSchema('edit', unknown, 100).safeParse({
        ...createCorrectPaymentForm(unknown),
        reason: 'Typo',
        ...values,
      })
    expect(parse({ amount: 40 }).success).toBe(true)
    expect(parse({}).success).toBe(false)
  })

  it('accepts moving a payment to the branch that took it', () => {
    expect(
      issues('edit', { branchId: 'branch-2', reason: 'Paid at Riffa' }),
    ).toEqual([])
  })

  it('refuses clearing a known method', () => {
    const [issue] = issues('edit', { reason: 'Typo', paymentType: '' })
    expect(issue.message).toMatch(/pick a payment method/i)
    expect(issue.path).toEqual(['paymentType'])
  })

  it('refuses a zero amount', () => {
    const [issue] = issues('edit', { reason: 'Typo', amount: 0 })
    expect(issue.message).toMatch(/greater than zero/i)
  })
})
