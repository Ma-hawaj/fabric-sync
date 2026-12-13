import { describe, expect, it } from 'vitest'
import { datedFilename, toCsv } from './csv'

describe('toCsv', () => {
  it('quotes only cells that need it and joins rows with CRLF', () => {
    expect(
      toCsv([
        ['Name', 'Note'],
        ['Linen, white', 'says "hi"'],
        ['Two\nlines', 'plain'],
      ]),
    ).toBe('Name,Note\r\n"Linen, white","says ""hi"""\r\n"Two\nlines",plain')
  })

  it('writes blanks, numbers and booleans as a spreadsheet expects', () => {
    expect(toCsv([[null, undefined, 12.5, -3, true, false, Number.NaN]])).toBe(
      ',,12.5,-3,Yes,No,',
    )
  })

  it('defuses text that a spreadsheet would run as a formula', () => {
    expect(toCsv([['=SUM(A1)', '+1', '-x', '@cmd', 'safe']])).toBe(
      "'=SUM(A1),'+1,'-x,'@cmd,safe",
    )
  })

  it('keeps Arabic text as is', () => {
    expect(toCsv([['زبرجد ١']])).toBe('زبرجد ١')
  })
})

describe('datedFilename', () => {
  it('dates the file in local time', () => {
    expect(datedFilename('inventory', new Date(2026, 0, 5, 23, 30))).toBe(
      'inventory-2026-01-05.csv',
    )
  })
})
