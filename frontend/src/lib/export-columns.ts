import type { ColumnKind, ExportSheet, SheetCell } from './sheet-export'

/** What the export dialog needs to offer a column. */
export interface ExportColumnOption {
  /** The table column's id where there is one, so the dialog can match it. */
  id: string
  /** Its heading in the file, and its name in the dialog. */
  header: string
  /** The dialog's heading it is listed under. */
  group: string
  /**
   * The table column that shows this value when it isn't the one named `id`:
   * a table's Price cell can hold several exported prices.
   */
  tableColumn?: string
}

/** One column a list can be exported with. */
export interface ExportColumn<T, TContext = void> extends ExportColumnOption {
  kind: ColumnKind
  /** `context` is whatever the export loaded beside the rows. */
  value: (row: T, context: TContext) => SheetCell
}

/**
 * The picked columns as a sheet, always in the order the list declares them.
 * Columns sharing an id are picked together (one quantity per location).
 */
export function pickedColumnsSheet<T, TContext>(
  name: string,
  columns: ExportColumn<T, TContext>[],
  picked: string[],
  rows: T[],
  context: TContext,
): ExportSheet {
  const chosen = columns.filter((column) => picked.includes(column.id))
  return {
    name,
    columns: chosen.map(({ header, kind }) => ({ header, kind })),
    rows: rows.map((row) => chosen.map((column) => column.value(row, context))),
  }
}

/**
 * The picked columns came to none in the file: "Quantity by location" when no
 * exported item is stocked anywhere.
 */
export class NoExportColumnsError extends Error {
  constructor() {
    super('The chosen columns have nothing to export. Choose another column.')
    this.name = 'NoExportColumnsError'
  }
}

/** The export columns whose values the table is showing. */
export function columnsInTable(
  columns: ExportColumnOption[],
  tableColumns: string[],
): string[] {
  return columns
    .filter(({ id, tableColumn = id }) => tableColumns.includes(tableColumn))
    .map(({ id }) => id)
}

const storageKey = (name: string) => `fabric-sync:export-columns:${name}`

/** The columns last exported from this list, or null if there are none. */
export function readExportColumns(
  name: string,
  columns: ExportColumnOption[],
): string[] | null {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(storageKey(name)) ?? 'null',
    )
    if (!Array.isArray(saved)) return null
    // A column since removed from the app is dropped.
    const known = columns.map(({ id }) => id).filter((id) => saved.includes(id))
    return known.length > 0 ? known : null
  } catch {
    return null
  }
}

export function saveExportColumns(name: string, picked: string[]): void {
  try {
    localStorage.setItem(storageKey(name), JSON.stringify(picked))
  } catch {
    // Exporting still works when browser storage is unavailable.
  }
}
