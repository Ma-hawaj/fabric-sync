import type { InvoiceOrderDraft } from '../types/invoice-form'

/** The most copies one "Duplicate" adds at a time. */
export const MAX_ORDER_COPIES = 20

/**
 * `count` new orders made exactly like `order`. Each copy is an ordinary new
 * order: it has its own key, isn't the saved order an edit started from (so
 * current pricing applies), and isn't part of a package (a package's thobes
 * are already all there).
 */
export function orderCopies(
  order: InvoiceOrderDraft,
  count: number,
): InvoiceOrderDraft[] {
  const copies = Math.min(Math.max(Math.trunc(count), 0), MAX_ORDER_COPIES)
  return Array.from({ length: copies }, () => ({
    ...order,
    key: crypto.randomUUID(),
    originalOrderId: undefined,
    originalPricing: undefined,
    packageKey: undefined,
  }))
}
