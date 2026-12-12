import type {
  CountStatus,
  Stocktake,
  StocktakeStatus,
} from '../types/stocktake'

export const STOCKTAKE_STATUS_LABELS: Record<StocktakeStatus, string> = {
  open: 'In progress',
  confirmed: 'Confirmed',
  abandoned: 'Abandoned',
}

/** Value is the API token, label what staff read. */
export const STOCKTAKE_STATUS_OPTIONS = (
  Object.entries(STOCKTAKE_STATUS_LABELS) as [StocktakeStatus, string][]
).map(([value, label]) => ({ value, label }))

export const COUNT_STATUS_LABELS: Record<CountStatus, string> = {
  uncounted: 'Not counted',
  match: 'Matches',
  over: 'Over',
  short: 'Short',
}

export const COUNT_STATUS_OPTIONS = (
  Object.entries(COUNT_STATUS_LABELS) as [CountStatus, string][]
).map(([value, label]) => ({ value, label }))

/** Whole-number percentage of the sheet counted, for the progress bar. */
export function progressPercent(
  stocktake: Pick<Stocktake, 'countedItems' | 'sheetItems'>,
): number {
  if (stocktake.sheetItems <= 0) return 0
  return Math.min(
    100,
    Math.floor((stocktake.countedItems / stocktake.sheetItems) * 100),
  )
}

/** `1,204 of 3,000 counted`. */
export function progressLabel(
  stocktake: Pick<Stocktake, 'countedItems' | 'sheetItems'>,
): string {
  return `${stocktake.countedItems.toLocaleString()} of ${stocktake.sheetItems.toLocaleString()} counted`
}

/** A quantity as staff read it: up to two decimals, no trailing zeros. */
export function formatQuantity(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 })
}
