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
