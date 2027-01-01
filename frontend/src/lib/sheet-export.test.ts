import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureDownloads } from './download-fixtures'
import {
  columnWidths,
  datedFilename,
  downloadBlob,
  downloadSheet,
  sheetToCsv,
  sheetToXlsx,
  sheetToXlsxRows,
  uniqueHeaders,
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

describe('dates', () => {
  // Late evening, local time: the UTC day and hour differ in most zones.
  const evening = new Date(2026, 0, 5, 23, 30)
  const sheet: ExportSheet = {
    name: 'Orders',
    columns: [
      { header: 'Date', kind: 'date' },
      { header: 'Collected', kind: 'datetime' },
    ],
    rows: [
      [evening, evening],
      [null, new Date('not a date')],
    ],
  }

  it('are real Excel dates holding the local day and time', () => {
    const [, row, blank] = sheetToXlsxRows(sheet)
    expect(row).toEqual([
      {
        value: new Date(Date.UTC(2026, 0, 5)),
        type: Date,
        format: 'dd mmm yyyy',
        align: 'left',
      },
      {
        value: new Date(Date.UTC(2026, 0, 5, 23, 30)),
        type: Date,
        format: 'dd mmm yyyy hh:mm',
        align: 'left',
      },
    ])
    expect(blank).toEqual([null, null])
  })

  it('are sortable text in a CSV', () => {
    expect(sheetToCsv(sheet)).toBe(
      'Date,Collected\r\n2026-01-05,2026-01-05 23:30\r\n,',
    )
  })
})

describe('columnWidths', () => {
  it('fits the longest value, with a floor', () => {
    expect(columnWidths(SHEET)).toEqual([14, 8, 8, 8, 11])
  })

  it('counts the thousands separators money is shown with', () => {
    const sheet: ExportSheet = {
      name: 'Prices',
      columns: [{ header: 'Price', kind: 'money' }],
      rows: [[1234567.5]],
    }
    // "1,234,567.500" is 13 characters, plus padding.
    expect(columnWidths(sheet)).toEqual([15])
  })
})

describe('uniqueHeaders', () => {
  it('numbers a repeated header, ignoring case', () => {
    expect(
      uniqueHeaders([
        { header: 'SKU', kind: 'text' },
        { header: 'Main Store', kind: 'number' },
        { header: 'main store', kind: 'number' },
        { header: 'sku', kind: 'number' },
        { header: 'Main Store (2)', kind: 'number' },
      ]),
    ).toEqual([
      'SKU',
      'Main Store',
      'main store (2)',
      'sku (2)',
      'Main Store (2) (2)',
    ])
  })

  it('writes unique headers to both formats', () => {
    const sheet: ExportSheet = {
      name: 'Stock',
      columns: [
        { header: 'Main Store', kind: 'number' },
        { header: 'Main Store', kind: 'number' },
      ],
      rows: [[1, 2]],
    }
    expect(sheetToCsv(sheet).split('\r\n')[0]).toBe('Main Store,Main Store (2)')
    expect(sheetToXlsxRows(sheet)[0].map((cell) => cell?.value)).toEqual([
      'Main Store',
      'Main Store (2)',
    ])
  })
})

describe('downloadSheet', () => {
  it('starts a CSV with the UTF-8 byte-order mark', async () => {
    const { blobs } = captureDownloads()
    await downloadSheet(SHEET, 'csv', 'products')
    const bytes = new Uint8Array(await blobs[0].arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  })
})

describe('downloadBlob', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the object URL long enough for a slow download to read it', () => {
    vi.useFakeTimers()
    captureDownloads()
    downloadBlob('a.csv', new Blob(['x']))
    vi.advanceTimersByTime(5_000)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:download-1')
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
