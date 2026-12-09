import { describe, expect, it } from 'vitest'
import {
  createStocktakeForm,
  lineVariance,
  mergeSheet,
  sheetRowVisible,
  stocktakePayload,
  stocktakeSchema,
  summarizeStocktake,
} from './stocktake-schema'
import type { StocktakeFormValues } from './stocktake-schema'
import type { StocktakeSheetRow } from '../types/stock'

const SHEET: StocktakeSheetRow[] = [
  {
    itemKind: 'material',
    itemId: 'm-1',
    name: 'Zabrjad 1',
    sku: 'GS160-1',
    family: 'Zabrjad',
    unit: 'meters',
    systemQuantity: 12.5,
    reorderLevel: null,
    stocked: true,
  },
  {
    itemKind: 'product',
    itemId: 'p-1',
    name: 'Cufflinks',
    sku: null,
    family: null,
    unit: null,
    systemQuantity: 0,
    reorderLevel: null,
    stocked: false,
  },
]

function counted(first: number | '', second: number | ''): StocktakeFormValues {
  const values = createStocktakeForm('loc-1', SHEET)
  values.lines[0].counted = first
  values.lines[1].counted = second
  return values
}

function firstIssue(values: StocktakeFormValues) {
  const result = stocktakeSchema.safeParse(values)
  return result.success ? null : result.error.issues[0]
}

describe('stocktakeSchema', () => {
  it('starts with every line blank, which cannot be confirmed', () => {
    const blank = createStocktakeForm('loc-1', SHEET)
    expect(blank.lines.map((line) => line.expected)).toEqual([12.5, 0])
    const issue = firstIssue(blank)
    expect(issue?.message).toMatch(/at least one count/i)
    expect(issue?.path).toEqual(['lines'])
  })

  it('requires a location', () => {
    const issue = firstIssue({ ...counted(1, ''), locationId: '' })
    expect(issue?.message).toMatch(/pick a location/i)
    expect(issue?.path).toEqual(['locationId'])
  })

  it('rejects negative counts and more than two decimals on the line', () => {
    expect(firstIssue(counted(-1, ''))?.path).toEqual(['lines', 0, 'counted'])
    const issue = firstIssue(counted('', 1.005))
    expect(issue?.message).toMatch(/two decimal places/i)
    expect(issue?.path).toEqual(['lines', 1, 'counted'])
  })

  it('accepts a count of zero', () => {
    expect(stocktakeSchema.safeParse(counted(0, '')).success).toBe(true)
  })
})

describe('stocktake helpers', () => {
  it('works out each variance and the summary from counted lines only', () => {
    const values = counted(10.25, '')
    expect(lineVariance(values.lines[0])).toBe(-2.25)
    expect(lineVariance(values.lines[1])).toBeNull()
    expect(summarizeStocktake(values.lines)).toEqual({
      counted: 1,
      adjusted: 1,
      netVariance: -2.25,
    })
    expect(summarizeStocktake(counted(12.5, 3).lines)).toEqual({
      counted: 2,
      adjusted: 1,
      netVariance: 3,
    })
  })

  it('sends only counted lines, with the quantity the sheet showed', () => {
    const values = { ...counted('', 4), note: '  Year end  ' }
    expect(stocktakePayload(values)).toEqual({
      locationId: 'loc-1',
      note: 'Year end',
      lines: [
        {
          itemKind: 'product',
          itemId: 'p-1',
          expectedQuantity: 0,
          countedQuantity: 4,
        },
      ],
    })
    expect(stocktakePayload(counted(1, '')).note).toBeUndefined()
  })

  it('keeps counts when a refreshed sheet brings new system quantities', () => {
    const lines = counted(10, '').lines
    const refreshed = [{ ...SHEET[0], systemQuantity: 11 }, SHEET[1]]
    expect(mergeSheet(lines, refreshed)).toEqual([
      { itemKind: 'material', itemId: 'm-1', expected: 11, counted: 10 },
      { itemKind: 'product', itemId: 'p-1', expected: 0, counted: '' },
    ])
  })

  it('hides unrecorded items unless asked, but never a counted one', () => {
    expect(sheetRowVisible(SHEET[1], '', true, false)).toBe(false)
    expect(sheetRowVisible(SHEET[1], '', true, true)).toBe(true)
    expect(sheetRowVisible(SHEET[1], '', false, false)).toBe(true)
    expect(sheetRowVisible(SHEET[0], 'gs160', true, false)).toBe(true)
    expect(sheetRowVisible(SHEET[0], 'zabr', true, false)).toBe(true)
    expect(sheetRowVisible(SHEET[0], 'cuff', true, false)).toBe(false)
  })
})
