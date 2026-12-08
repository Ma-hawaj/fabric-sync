import { describe, expect, it } from 'vitest'
import {
  createEmptyColour,
  createEmptyNewFamilyForm,
  newFamilyPayload,
  newFamilySchema,
  uniqueColourName,
} from './new-family-schema'

function valid() {
  return {
    ...createEmptyNewFamilyForm(),
    name: 'Zabrjad',
    juniorPrice: 25,
    normalPrice: 30,
    largePrice: 35,
    colours: [createEmptyColour('Zabrjad 1')],
  }
}

function firstIssue(input: ReturnType<typeof valid>) {
  const result = newFamilySchema.safeParse(input)
  return result.success ? null : result.error.issues[0]
}

describe('newFamilySchema', () => {
  it('accepts a priced family with named colours', () => {
    expect(firstIssue(valid())).toBeNull()
  })

  it('needs a name on every colour', () => {
    const issue = firstIssue({
      ...valid(),
      colours: [createEmptyColour('Zabrjad 1'), createEmptyColour(' ')],
    })
    expect(issue?.message).toMatch(/enter a colour name/i)
    expect(issue?.path).toEqual(['colours', 1, 'name'])
  })

  it('asks where opening stock goes once a quantity is entered', () => {
    const issue = firstIssue({
      ...valid(),
      colours: [{ ...createEmptyColour('Zabrjad 1'), quantity: 4 }],
    })
    expect(issue?.message).toMatch(/opening stock/i)
    expect(issue?.path).toEqual(['locationId'])
  })

  it('sends no stock for a colour left blank, even with a location picked', () => {
    const payload = newFamilyPayload({ ...valid(), locationId: 'loc-1' })
    expect(payload.colours[0].entries).toEqual([])
  })
})

describe('uniqueColourName', () => {
  it('suggests the lowest number not already on the form', () => {
    expect(uniqueColourName('Zabrjad', ['Zabrjad 1', 'Zabrjad 3'])).toBe(
      'Zabrjad 2',
    )
    expect(uniqueColourName('Zabrjad', [' zabrjad  1', 'Zabrjad 2'])).toBe(
      'Zabrjad 3',
    )
    expect(uniqueColourName('  ', ['x'])).toBe('')
  })
})
