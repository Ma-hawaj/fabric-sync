import { createEmptyOrder } from '../types/invoice-form'
import type { InvoiceOrderDraft } from '../types/invoice-form'
import { DESIGN_SLOTS } from './design-slots'
import type { DesignSlotField } from './design-slots'

/** The most copies one "Duplicate" adds at a time. */
export const MAX_ORDER_COPIES = 20

/**
 * What a copy keeps: the whole order, or only how it is made — for a
 * customer having the same style cut from several different fabrics.
 */
export type OrderCopyMode = 'everything' | 'designs'

/**
 * `count` new orders made like `order`. Each copy is an ordinary new order:
 * it has its own key, isn't the saved order an edit started from (so current
 * pricing applies), and isn't part of a package (a package's thobes are
 * already all there).
 *
 * `designs` keeps the seven design choices, the note and the fabric length
 * (the customer's size doesn't change with the fabric), and leaves the fabric,
 * its stock location, production location and urgency for each copy to
 * choose.
 */
export function orderCopies(
  order: InvoiceOrderDraft,
  count: number,
  copy: OrderCopyMode = 'everything',
): InvoiceOrderDraft[] {
  const copies = Math.min(Math.max(Math.trunc(count), 0), MAX_ORDER_COPIES)
  return Array.from({ length: copies }, () => {
    if (copy === 'designs') {
      const blank = createEmptyOrder()
      for (const field of Object.keys(DESIGN_SLOTS) as DesignSlotField[])
        blank[field] = order[field]
      return {
        ...blank,
        moreDetails: order.moreDetails,
        materialAmount: order.materialAmount,
      }
    }
    return {
      ...order,
      key: crypto.randomUUID(),
      originalOrderId: undefined,
      originalPricing: undefined,
      packageKey: undefined,
    }
  })
}
