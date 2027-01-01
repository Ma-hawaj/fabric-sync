import { multiSelectParam } from '@/lib/list-params'

/**
 * URL keys the movements page reads to show one item's history. They must not
 * match a column id: each filterable column also owns a URL key of its own name
 * (`itemName` would turn into a "contains" filter on the item column).
 */
export const ITEM_KEY = 'item'
export const ITEM_NAME_KEY = 'itemLabel'

/**
 * Narrows a list request to one item. It travels as its own `item`
 * parameter, not as one of the table's filters, for two reasons: the server
 * ANDs it in front of the table's filters even when they are joined with "any
 * rule", and it shows as a banner with a clear button rather than as a rule
 * chip holding a raw id.
 */
export function withItemScope(
  searchParams: URLSearchParams,
  itemId: string | null,
): URLSearchParams {
  if (!itemId) return searchParams
  const next = new URLSearchParams(searchParams)
  next.set(ITEM_KEY, itemId)
  return next
}

/** Where an inventory or product row action sends staff to see its history. */
export function stockHistorySearch(item: { id: string; name: string }) {
  return { [ITEM_KEY]: item.id, [ITEM_NAME_KEY]: item.name }
}

/**
 * The Stock History page narrowed to the stocktake movements at a location,
 * through the table's own filter keys (`reason`, `location`), so the rules
 * show as ordinary filter chips that staff can widen.
 */
export function stocktakeHistorySearch(location: string) {
  return { reason: 'stocktake', location: multiSelectParam(location) }
}

/** A signed quantity as staff read it: "+5", "−2.5". */
export function formatChange(value: number): string {
  const magnitude = Math.abs(value).toLocaleString('en-US', {
    maximumFractionDigits: 2,
  })
  return value > 0 ? `+${magnitude}` : value < 0 ? `−${magnitude}` : '0'
}
