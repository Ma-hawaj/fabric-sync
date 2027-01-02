import { describe, expect, it } from 'vitest'
import { reportFixture } from '../test-fixtures'
import type { BranchDayReport } from '../types/branch-closing'
import {
  countsSchema,
  createEmptyCountsForm,
  createEmptyExpenseForm,
  expenseSchema,
  openingSchema,
  reasonSchema,
} from './branch-closing-schema'
import type { CountsFormValues } from './branch-closing-schema'

const matching = { actualCash: 69.5, actualBenefit: 0, actualCard: 0 }

function countIssues(
  values: Partial<CountsFormValues>,
  report: BranchDayReport = reportFixture(),
) {
  const result = countsSchema(report).safeParse({
    ...createEmptyCountsForm(),
    ...values,
  })
  return result.success ? [] : result.error.issues
}

describe('countsSchema', () => {
  it('asks for every counted total', () => {
    const issues = countIssues({})
    expect(issues.map((issue) => issue.path[0])).toEqual([
      'actualCash',
      'actualBenefit',
      'actualCard',
    ])
    expect(issues[0].message).toMatch(/enter an amount, or zero/i)
  })

  it('needs no notes when everything matches', () => {
    expect(countIssues(matching)).toEqual([])
  })

  it.each([
    [{ actualCash: 69 }, {}, /explain the difference/i],
    [{ actualCash: 74.5, cashAdded: 5 }, {}, /where the added cash/i],
    [{}, { businessDate: '2026-12-21' }, /closed late/i],
  ])('asks for notes when %o in %o', (values, report, message) => {
    const input = { ...matching, ...values }
    const [issue] = countIssues(input, reportFixture(report))
    expect(issue.message).toMatch(message)
    expect(issue.path).toEqual(['notes'])
    expect(
      countIssues({ ...input, notes: 'Counted twice' }, reportFixture(report)),
    ).toEqual([])
  })

  it('takes a negative card total but not negative cash', () => {
    const [issue] = countIssues({ ...matching, actualCash: -1, notes: 'x' })
    expect(issue.path).toEqual(['actualCash'])
    expect(countIssues({ ...matching, actualCard: -3, notes: 'x' })).toEqual([])
  })

  it('counts to the fils', () => {
    const [issue] = countIssues({ ...matching, actualCash: 1.2345, notes: 'x' })
    expect(issue.message).toMatch(/three decimal places/i)
  })
})

describe('openingSchema', () => {
  const carried = { date: '2026-12-19', amount: 40 }

  it('asks why the drawer differs from the last closing', () => {
    const schema = openingSchema(carried, false)
    const result = schema.safeParse({ amount: 35, notes: ' ' })
    expect(result.error?.issues[0].message).toMatch(/left BHD 40\.000/i)
    expect(result.error?.issues[0].path).toEqual(['notes'])
    expect(schema.safeParse({ amount: 40, notes: '' }).success).toBe(true)
  })

  it('always needs a reason for a correction', () => {
    const result = openingSchema(null, true).safeParse({ amount: 1, notes: '' })
    expect(result.error?.issues[0].message).toMatch(/being corrected/i)
  })
})

describe('expenseSchema', () => {
  it('needs an amount above zero and what it was for', () => {
    const result = expenseSchema.safeParse({
      ...createEmptyExpenseForm(),
      amount: 0,
    })
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([
      'amount',
      'reason',
    ])
  })
})

it('needs a reason to void or reopen', () => {
  const result = reasonSchema.safeParse({ reason: '  ' })
  expect(result.error?.issues[0].message).toMatch(/give a reason/i)
})
