import { describe, expect, it } from 'vitest'
import { createEmptyCustomerForm } from '../types/customer-form'
import type { CustomerFormValues } from '../types/customer-form'
import {
  customerFormSchema,
  measurementRecordSchema,
  parseCustomerNumber,
} from './customer-schema'
import { createEmptyMeasurement } from '../types/measurement-form'

function values(overrides: Partial<CustomerFormValues>): CustomerFormValues {
  return {
    ...createEmptyCustomerForm(),
    name: 'Ahmed',
    mobileNo: '0500000000',
    ...overrides,
  }
}

function issues(input: CustomerFormValues) {
  const result = customerFormSchema.safeParse(input)
  return result.success ? [] : result.error.issues
}

describe('customerFormSchema', () => {
  it('passes without a measurement when none is added', () => {
    expect(issues(values({ addMeasurement: false }))).toEqual([])
  })

  it('rejects a measurement without a type', () => {
    const input = values({
      addMeasurement: true,
      measurement: {
        ...createEmptyCustomerForm().measurement,
        type: '',
        fit: 'medium',
      },
    })
    const error = issues(input).find((issue) =>
      issue.path.join('.').endsWith('type'),
    )
    expect(error?.message).toMatch(/measurement type/i)
    expect(error?.path).toEqual(['measurement', 'type'])
  })

  it.each(['', '   ', '\t\n', '\u2003'])('rejects a blank fit: %j', (fit) => {
    const input = values({
      addMeasurement: true,
      measurement: {
        ...createEmptyCustomerForm().measurement,
        type: 'body',
        fit,
      },
    })
    const error = issues(input).find((issue) =>
      issue.path.join('.').endsWith('fit'),
    )
    expect(error?.message).toMatch(/enter a fit/i)
    expect(error?.path).toEqual(['measurement', 'fit'])
  })

  it('rejects a measurement with an unknown type', () => {
    const blank = createEmptyCustomerForm().measurement
    const badType = issues(
      values({
        addMeasurement: true,
        measurement: { ...blank, type: 'shirt', fit: 'medium' },
      }),
    )
    expect(
      badType.some((issue) => issue.path.join('.') === 'measurement.type'),
    ).toBe(true)
  })

  it.each([
    'loose',
    'fit',
    'medium',
    'Slim with extra chest room',
    'واسع',
    '42',
    ' medium ',
  ])('accepts a custom fit: %s', (fit) => {
    const input = values({
      addMeasurement: true,
      measurement: {
        ...createEmptyCustomerForm().measurement,
        type: 'thobe',
        fit,
      },
    })
    expect(issues(input)).toEqual([])
  })
})

describe('measurementRecordSchema', () => {
  it('requires a type and a fit on a new visit', () => {
    const result = measurementRecordSchema.safeParse({
      measurement: { ...createEmptyMeasurement(), type: '', fit: '  ' },
    })

    expect(result.success).toBe(false)
    const found = result.success ? [] : result.error.issues
    expect(found.map((issue) => issue.path)).toEqual([
      ['measurement', 'type'],
      ['measurement', 'fit'],
    ])
    expect(found[0].message).toMatch(/pick a measurement type/i)
    expect(found[1].message).toMatch(/enter a fit/i)
  })

  it('passes a complete visit', () => {
    expect(
      measurementRecordSchema.safeParse({
        measurement: createEmptyMeasurement(),
      }).success,
    ).toBe(true)
  })
})

describe('customer number', () => {
  it('reads blank as automatic and accepts the C- prefix', () => {
    expect(parseCustomerNumber('  ')).toBeNull()
    expect(parseCustomerNumber('6216')).toBe(6216)
    expect(parseCustomerNumber(' C-6216 ')).toBe(6216)
    expect(parseCustomerNumber('c6216')).toBe(6216)
  })

  it.each(['0', '-4', '12.5', 'abc'])('rejects %j', (customerNumber) => {
    const found = issues(values({ customerNumber }))
    expect(found).toHaveLength(1)
    expect(found[0].path).toEqual(['customerNumber'])
    expect(found[0].message).toMatch(/whole number above zero/i)
  })
})
