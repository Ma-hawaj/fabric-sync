/** One spreadsheet cell: blanks stay empty, numbers stay numeric. */
export type CsvCell = string | number | boolean | null | undefined

// A leading =, +, -, @, tab or carriage return makes Excel and Sheets read a
// text cell as a formula. Names and SKUs are typed by staff, so text is
// prefixed with an apostrophe rather than trusted. Numbers are never prefixed —
// a negative quantity is a number, not a formula.
const FORMULA_START = /^[=+\-@\t\r]/

function cellText(cell: CsvCell): string {
  if (cell == null) return ''
  if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : ''
  if (typeof cell === 'boolean') return cell ? 'Yes' : 'No'
  return FORMULA_START.test(cell) ? `'${cell}` : cell
}

function quote(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** RFC 4180 CSV: CRLF line endings, quoted only where needed. */
export function toCsv(rows: CsvCell[][]): string {
  return rows
    .map((row) => row.map((cell) => quote(cellText(cell))).join(','))
    .join('\r\n')
}

/**
 * Saves `csv` as a file. The byte-order mark is what makes Excel read the file
 * as UTF-8 — without it, Arabic names open as mojibake.
 */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' })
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

/** `name-YYYY-MM-DD.csv`, dated in the user's own time zone. */
export function datedFilename(name: string, date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `${name}-${day}.csv`
}
