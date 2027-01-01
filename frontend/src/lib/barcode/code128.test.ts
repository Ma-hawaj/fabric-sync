import { describe, expect, it } from 'vitest'
import { BitArray, Code128Reader } from '@zxing/library'
import {
  BarcodeTextError,
  CODE128_PATTERNS,
  code128Values,
  code128Widths,
} from './code128'

/** Read the bars back with zxing's Code 128 decoder, as a scanner would. */
function decode(text: string, scale = 2): string {
  const widths = code128Widths(text)
  const quiet = 10 * scale
  const modules = widths.reduce((sum, width) => sum + width, 0)
  const row = new BitArray(modules * scale + quiet * 2)
  let x = quiet
  widths.forEach((width, index) => {
    if (index % 2 === 0) row.setRange(x, x + width * scale)
    x += width * scale
  })
  return new Code128Reader().decodeRow(0, row, new Map()).getText()
}

describe('code128', () => {
  it('has a well-formed pattern table', () => {
    expect(CODE128_PATTERNS).toHaveLength(107)
    CODE128_PATTERNS.forEach((pattern, value) => {
      const modules = Array.from(pattern, Number).reduce((a, b) => a + b, 0)
      expect(modules, `value ${value}`).toBe(value === 106 ? 13 : 11)
    })
    expect(new Set(CODE128_PATTERNS).size).toBe(107)
  })

  it.each([
    'P04821937',
    'F12345678',
    'JC-100',
    'CL-1',
    'TB-22',
    '12345678',
    '1234567',
    '6291041500213',
    'A1234B',
    'AB12CD345678',
    'Hello, world! ~{}|',
    '0',
    'X',
  ])('round-trips %s through a decoder', (text) => {
    expect(decode(text)).toBe(text)
  })

  it('packs digit runs two to a symbol', () => {
    // Start, P, Code C, four pairs, check.
    expect(code128Values('P04821937')).toHaveLength(8)
    // Start C, four pairs, check.
    expect(code128Values('12345678')).toHaveLength(6)
    // Short digit runs stay in set B: start, J, C, -, 1, 0, 0, check.
    expect(code128Values('JC-100')).toHaveLength(8)
  })

  it('computes the check symbol', () => {
    // Start B (104) + "A" (33): (104 + 33 * 1) % 103 = 34.
    expect(code128Values('A')).toEqual([104, 33, 34])
  })

  it('refuses text a barcode cannot carry', () => {
    expect(() => code128Values('')).toThrow(BarcodeTextError)
    expect(() => code128Values('قماش')).toThrow(/can't go in a barcode/)
    expect(() => code128Values('tab\there')).toThrow(BarcodeTextError)
  })
})
