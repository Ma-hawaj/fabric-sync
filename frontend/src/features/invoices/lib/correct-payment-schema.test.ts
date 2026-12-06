import { describe, expect, it } from 'vitest'
import {
  correctPaymentSchema,
  createCorrectPaymentForm,
} from './correct-payment-schema'

const payment = { amount: 50, paymentType: 'cash' as const }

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
    expect(issue.message).toMatch(/change the amount or the method/i)
    expect(issue.path).toEqual(['amount'])
    expect(issues('edit', { reason: 'Typo', paymentType: 'card' })).toEqual([])
  })

  it('refuses an amount that would overpay the invoice', () => {
    const [issue] = issues('edit', { reason: 'Typo', amount: 120 })
    expect(issue.message).toMatch(/more than the invoice/i)
    expect(issue.path).toEqual(['amount'])
  })

  it('refuses a zero amount', () => {
    const [issue] = issues('edit', { reason: 'Typo', amount: 0 })
    expect(issue.message).toMatch(/greater than zero/i)
  })
})
