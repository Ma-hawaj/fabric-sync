import { describe, expect, it } from 'vitest'
import {
  closeStocktakeSchema,
  createEmptyStartStocktakeForm,
  parseCount,
  startStocktakeSchema,
} from './stocktake-schema'
import { progressLabel, progressPercent } from './stocktake-labels'

describe('startStocktakeSchema', () => {
  it('needs a location', () => {
    const result = startStocktakeSchema.safeParse(
      createEmptyStartStocktakeForm(),
    )
    expect(result.success).toBe(false)
    const issue = result.error?.issues[0]
    expect(issue?.message).toMatch(/pick a location/i)
    expect(issue?.path).toEqual(['locationId'])
  })

  it('accepts a location with or without a note', () => {
    expect(
      startStocktakeSchema.safeParse(createEmptyStartStocktakeForm('loc-1'))
        .success,
    ).toBe(true)
    expect(
      startStocktakeSchema.safeParse({ locationId: 'loc-1', note: 'Q4' })
        .success,
    ).toBe(true)
  })

  it('bounds the note', () => {
    const result = closeStocktakeSchema.safeParse({ note: 'x'.repeat(1001) })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toMatch(/under 1,000/i)
    expect(result.error?.issues[0]?.path).toEqual(['note'])
  })
})

describe('parseCount', () => {
  it('reads whole and two-decimal counts', () => {
    expect(parseCount('12')).toEqual({ ok: true, value: 12 })
    expect(parseCount(' 3.25 ')).toEqual({ ok: true, value: 3.25 })
    expect(parseCount('0')).toEqual({ ok: true, value: 0 })
  })

  it('refuses blanks, negatives, extra decimals and junk', () => {
    expect(parseCount('')).toMatchObject({ ok: false })
    expect(parseCount('-1')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/zero or more/i) as unknown,
    })
    expect(parseCount('1.234')).toMatchObject({ ok: false })
    expect(parseCount('abc')).toMatchObject({ ok: false })
    expect(parseCount('100000000')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/smaller/i) as unknown,
    })
  })
})

describe('progress', () => {
  it('reports how much of the sheet is counted', () => {
    expect(progressPercent({ countedItems: 1, sheetItems: 3 })).toBe(33)
    expect(progressPercent({ countedItems: 0, sheetItems: 0 })).toBe(0)
    expect(progressLabel({ countedItems: 1204, sheetItems: 3000 })).toBe(
      '1,204 of 3,000 counted',
    )
  })
})
