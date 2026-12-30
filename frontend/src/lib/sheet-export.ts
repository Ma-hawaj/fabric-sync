import type { Cell, Row } from 'write-excel-file/browser'

import { toCsv } from './csv'
import type { CsvCell } from './csv'
import { serializeFilterDate } from './filter-date'

export type ExportFormat = 'xlsx' | 'csv'

/**
 * How a column is written. `text` stays text in Excel (a SKU like "0012"
 * keeps its zeros), `money` shows three decimals (BHD is a fils currency),
 * `boolean` reads Yes/No, `date` and `datetime` are real Excel dates (so they
 * sort and filter by month), written as the user's own local day and time.
 */
export type ColumnKind =
  'text' | 'number' | 'money' | 'boolean' | 'date' | 'datetime'

export type SheetCell = CsvCell | Date

export interface SheetColumn {
  header: string
  kind: ColumnKind
}

/**
 * One exported table, independent of file format: the CSV and the xlsx are
 * both written from this, so the two can't disagree about what's in them.
 */
export interface ExportSheet {
  /** The sheet tab's name in xlsx. */
  name: string
  columns: SheetColumn[]
  rows: SheetCell[][]
  /** Rows to tint in xlsx (low stock); same length as `rows` when given. */
  highlight?: boolean[]
}

const MONEY_FORMAT = '#,##0.000'
// The month is spelled out, so 03/04 can't be read the wrong way round.
const DATE_FORMAT = 'dd mmm yyyy'
const DATETIME_FORMAT = 'dd mmm yyyy hh:mm'
const HEADER_BACKGROUND = '#E7E6E6'
const HIGHLIGHT_BACKGROUND = '#FCE4E4'
const MIN_WIDTH = 8

// Numbers line up on the right and Yes/No sits centred; a header follows its
// column so it sits over its values.
const ALIGN = {
  text: 'left',
  number: 'right',
  money: 'right',
  boolean: 'center',
  date: 'left',
  datetime: 'left',
} as const
const MAX_WIDTH = 40

/**
 * The header row with every header made unique: a repeat gets " (2)", " (3)"…
 * Headers are partly data (one column per location, by name), so two
 * locations sharing a name, or one named like a fixed column ("SKU"), would
 * otherwise give a sheet two columns a pivot or lookup can't tell apart.
 * Compared ignoring case, as Excel does for table headers.
 */
export function uniqueHeaders(columns: SheetColumn[]): string[] {
  const taken = new Set<string>()
  return columns.map(({ header }) => {
    let unique = header
    for (let n = 2; taken.has(unique.toLowerCase()); n++) {
      unique = `${header} (${n})`
    }
    taken.add(unique.toLowerCase())
    return unique
  })
}

/** `YYYY-MM-DD`, with ` HH:mm` for a datetime, in the user's time zone. */
function csvDate(date: Date, kind: ColumnKind): string {
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = serializeFilterDate(date)
  return kind === 'datetime'
    ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    : day
}

export function sheetToCsv(sheet: ExportSheet): string {
  const rows = sheet.rows.map((row) =>
    row.map((cell, index) =>
      cell instanceof Date ? csvDate(cell, sheet.columns[index].kind) : cell,
    ),
  )
  return toCsv([uniqueHeaders(sheet.columns), ...rows])
}

/**
 * The local wall-clock time as if it were UTC. Excel dates carry no time zone
 * and the writer stores a Date's UTC fields, which would put an evening
 * invoice hours off and a local midnight on the day before.
 */
function excelDate(date: Date, kind: ColumnKind): Date {
  const time = kind === 'datetime' ? [date.getHours(), date.getMinutes()] : []
  return new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), ...time),
  )
}

function xlsxCell(
  value: SheetCell,
  kind: ColumnKind,
  backgroundColor: string | undefined,
): Cell {
  const style = backgroundColor ? { backgroundColor } : {}
  if (value == null || value === '') {
    // A blank cell in a tinted row still carries the tint.
    return backgroundColor ? { ...style } : null
  }
  if (typeof value === 'boolean') {
    return {
      value: value ? 'Yes' : 'No',
      type: String,
      align: ALIGN.boolean,
      ...style,
    }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return backgroundColor ? { ...style } : null
    return kind === 'money'
      ? { value, type: Number, format: MONEY_FORMAT, align: 'right', ...style }
      : { value, type: Number, align: 'right', ...style }
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return backgroundColor ? { ...style } : null
    }
    return {
      value: excelDate(value, kind),
      type: Date,
      format: kind === 'datetime' ? DATETIME_FORMAT : DATE_FORMAT,
      align: 'left',
      ...style,
    }
  }
  // `@` marks the cell as text, so Excel doesn't turn "3-4" into a date.
  // Left-aligned explicitly: Excel right-aligns Arabic text by default,
  // which runs an Arabic name into the next column's value.
  return { value, type: String, format: '@', align: 'left', ...style }
}

function displayLength(value: SheetCell, kind: ColumnKind): number {
  if (value == null) return 0
  if (typeof value === 'boolean') return 3
  if (value instanceof Date) {
    return (kind === 'datetime' ? DATETIME_FORMAT : DATE_FORMAT).length
  }
  if (typeof value === 'number') {
    // Money is shown as #,##0.000, separators included.
    return kind === 'money'
      ? value.toLocaleString('en-US', {
          minimumFractionDigits: 3,
          maximumFractionDigits: 3,
        }).length
      : String(value).length
  }
  return value.length
}

/** Fits each column to its longest value, within reason. */
export function columnWidths(sheet: ExportSheet): number[] {
  const headers = uniqueHeaders(sheet.columns)
  return sheet.columns.map((column, index) => {
    const longest = sheet.rows.reduce(
      (max, row) => Math.max(max, displayLength(row[index], column.kind)),
      headers[index].length,
    )
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest + 2))
  })
}

/** The xlsx cells: a bold header, then typed, formatted, tinted data rows. */
export function sheetToXlsxRows(sheet: ExportSheet): Row[] {
  const headers = uniqueHeaders(sheet.columns)
  const header: Row = sheet.columns.map((column, index) => ({
    value: headers[index],
    type: String,
    fontWeight: 'bold',
    backgroundColor: HEADER_BACKGROUND,
    align: ALIGN[column.kind],
  }))
  const rows = sheet.rows.map((row, rowIndex): Row => {
    const tint = sheet.highlight?.[rowIndex] ? HIGHLIGHT_BACKGROUND : undefined
    return sheet.columns.map((column, index) =>
      xlsxCell(row[index], column.kind, tint),
    )
  })
  return [header, ...rows]
}

export async function sheetToXlsx(sheet: ExportSheet): Promise<Blob> {
  // Loaded on demand: the writer stays out of the app bundle until someone
  // actually exports.
  const { default: writeXlsxFile } = await import('write-excel-file/browser')
  return writeXlsxFile(sheetToXlsxRows(sheet), {
    sheet: sheet.name,
    columns: columnWidths(sheet).map((width) => ({ width })),
    // Header stays in view and gets filter arrows on every column. The range
    // is spelled out: `autoFilter: true` can't count the columns when
    // `columns` only carries widths.
    stickyRowsCount: 1,
    autoFilter: {
      from: { row: 1, column: 1 },
      to: {
        row: sheet.rows.length + 1,
        column: Math.max(sheet.columns.length, 1),
      },
    },
  }).toBlob()
}

/** `name-YYYY-MM-DD.ext`, dated in the user's own time zone. */
export function datedFilename(
  name: string,
  format: ExportFormat,
  date = new Date(),
): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `${name}-${day}.${format}`
}

const REVOKE_DELAY_MS = 60_000

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  try {
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    // The click only starts the download; the browser reads the blob after
    // it returns, and Safari or a large file on a slow disk can take seconds.
    // Revoking early fails the download, so the URL is kept for a minute.
    window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS)
  }
}

/** Written escaped: as a literal it's invisible and reads as `''`. */
export const UTF8_BOM = '\uFEFF'

/** Writes `sheet` in `format` and saves it as `name-YYYY-MM-DD.<format>`. */
export async function downloadSheet(
  sheet: ExportSheet,
  format: ExportFormat,
  name: string,
): Promise<void> {
  const blob =
    format === 'xlsx'
      ? await sheetToXlsx(sheet)
      : // The byte-order mark is what makes Excel read a CSV as UTF-8 —
        // without it, Arabic names open as mojibake.
        new Blob([UTF8_BOM, sheetToCsv(sheet)], {
          type: 'text/csv;charset=utf-8',
        })
  downloadBlob(datedFilename(name, format), blob)
}
