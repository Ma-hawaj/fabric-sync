import type { Cell, Row } from 'write-excel-file/browser'

import { toCsv } from './csv'
import type { CsvCell } from './csv'

export type ExportFormat = 'xlsx' | 'csv'

/**
 * How a column is written. `text` stays text in Excel (a SKU like "0012"
 * keeps its zeros), `money` shows three decimals (BHD is a fils currency),
 * `boolean` reads Yes/No.
 */
export type ColumnKind = 'text' | 'number' | 'money' | 'boolean'

export type SheetCell = CsvCell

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
} as const
const MAX_WIDTH = 40

export function sheetToCsv(sheet: ExportSheet): string {
  return toCsv([sheet.columns.map((column) => column.header), ...sheet.rows])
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
  // `@` marks the cell as text, so Excel doesn't turn "3-4" into a date.
  // Left-aligned explicitly: Excel right-aligns Arabic text by default,
  // which runs an Arabic name into the next column's value.
  return { value, type: String, format: '@', align: 'left', ...style }
}

function displayLength(value: SheetCell, kind: ColumnKind): number {
  if (value == null) return 0
  if (typeof value === 'boolean') return 3
  if (typeof value === 'number') {
    return kind === 'money' ? value.toFixed(3).length + 2 : String(value).length
  }
  return value.length
}

/** Fits each column to its longest value, within reason. */
export function columnWidths(sheet: ExportSheet): number[] {
  return sheet.columns.map((column, index) => {
    const longest = sheet.rows.reduce(
      (max, row) => Math.max(max, displayLength(row[index], column.kind)),
      column.header.length,
    )
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest + 2))
  })
}

/** The xlsx cells: a bold header, then typed, formatted, tinted data rows. */
export function sheetToXlsxRows(sheet: ExportSheet): Row[] {
  const header: Row = sheet.columns.map((column) => ({
    value: column.header,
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
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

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
        new Blob(['﻿', sheetToCsv(sheet)], {
          type: 'text/csv;charset=utf-8',
        })
  downloadBlob(datedFilename(name, format), blob)
}
