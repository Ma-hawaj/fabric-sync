import type { StockReason } from '../types/stock'

/** What staff read for each ledger reason, in the order the filter lists them. */
export const STOCK_REASON_LABELS: Record<StockReason, string> = {
  opening: 'Opening balance',
  receipt: 'Received',
  sale: 'Sale',
  sale_edit: 'Sale edit',
  return: 'Return',
  cancellation: 'Order cancelled',
  transfer_out: 'Moved out',
  transfer_in: 'Moved in',
  // Remove Stock and a storage-sheet import that corrects a quantity in
  // either direction.
  adjustment: 'Adjustment',
  stocktake: 'Stocktake',
  other: 'Other',
}

/** The reason filter's options: value is the API token, label what staff read. */
export const STOCK_REASON_OPTIONS = (
  Object.entries(STOCK_REASON_LABELS) as [StockReason, string][]
).map(([value, label]) => ({ value, label }))

export function stockReasonLabel(reason: string): string {
  return reason in STOCK_REASON_LABELS
    ? STOCK_REASON_LABELS[reason as StockReason]
    : reason
}
