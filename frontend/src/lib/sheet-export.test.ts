import { describe, expect, it } from 'vitest'
import {
  columnWidths,
  datedFilename,
  sheetToCsv,
  sheetToXlsx,
  sheetToXlsxRows,
} from './sheet-export'
import type { ExportSheet } from './sheet-export'

const SHEET: ExportSheet = {
  name: 'Products',
  columns: [
    { header: 'Product', kind: 'text' },
    { header: 'SKU', kind: 'text' },
    { header: 'Price', kind: 'money' },
    { header: 'Qty', kind: 'number' },
    { header: 'Low stock', kind: 'boolean' },
  ],
  rows: [
    ['Cufflinks', '0012', 4.5, 3, false],
    ['=HYPERLINK()', null, 12, undefined, true],
  ],
  highlight: [false, true],
}

describe('sheetToCsv', () => {
  it('writes the header then the rows', () => {
    expect(sheetToCsv(SHEET)).toBe(
      "Product,SKU,Price,Qty,Low stock\r\nCufflinks,0012,4.5,3,No\r\n'=HYPERLINK(),,12,,Yes",
    )
  })
})

describe('sheetToXlsxRows', () => {
  const [header, plain, tinted] = sheetToXlsxRows(SHEET)

  it('makes the header bold, shaded and aligned with its column', () => {
    expect(header[0]).toMatchObject({
      value: 'Product',
      fontWeight: 'bold',
      align: 'left',
    })
    expect(header[2]).toMatchObject({ value: 'Price', align: 'right' })
    expect(header[4]).toMatchObject({ value: 'Low stock', align: 'center' })
  })

  it('types every cell: text stays text, money gets three decimals', () => {
    expect(plain).toEqual([
      { value: 'Cufflinks', type: String, format: '@', align: 'left' },
      // "0012" is text, so Excel keeps its zeros.
      { value: '0012', type: String, format: '@', align: 'left' },
      { value: 4.5, type: Number, format: '#,##0.000', align: 'right' },
      { value: 3, type: Number, align: 'right' },
      { value: 'No', type: String, align: 'center' },
    ])
  })

  it('tints a highlighted row, blank cells included', () => {
    for (const cell of tinted) {
      expect(cell).toMatchObject({ backgroundColor: expect.any(String) })
    }
    // In xlsx a string is never a formula, so nothing needs defusing.
    expect(tinted[0]).toMatchObject({ value: '=HYPERLINK()', type: String })
    expect(tinted[1]).not.toHaveProperty('value')
  })
})

describe('columnWidths', () => {
  it('fits the longest value, with a floor', () => {
    expect(columnWidths(SHEET)).toEqual([14, 8, 10, 8, 11])
  })
})

describe('sheetToXlsx', () => {
  it('writes an xlsx file', async () => {
    const blob = await sheetToXlsx(SHEET)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    // An xlsx is a zip archive.
    expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK')
  })

  it('writes a sheet with no rows', async () => {
    const blob = await sheetToXlsx({ ...SHEET, rows: [], highlight: [] })
    expect(blob.size).toBeGreaterThan(0)
  })
})

describe('datedFilename', () => {
  it('dates the file in local time', () => {
    expect(
      datedFilename('inventory', 'xlsx', new Date(2026, 0, 5, 23, 30)),
    ).toBe('inventory-2026-01-05.xlsx')
  })
})
