import { FILTERS_KEY } from '@/lib/list-params'

/**
 * URL keys the movements page reads to show one item's history. They must not
 * match a column id: each filterable column also owns a URL key of its own name
 * (`itemName` would turn into a "contains" filter on the item column).
 */
export const ITEM_KEY = 'item'
export const ITEM_NAME_KEY = 'itemLabel'

/**
 * Adds an exact item filter to a list request. It is kept out of the table's
 * own filter state, so the item shows as a banner with a clear button rather
 * than as a rule chip holding a raw id.
 */
export function withItemFilter(
  searchParams: URLSearchParams,
  itemId: string | null,
): URLSearchParams {
  if (!itemId) return searchParams
  const next = new URLSearchParams(searchParams)
  const existing = next.get(FILTERS_KEY)
  const filters: unknown[] = existing ? (JSON.parse(existing) as unknown[]) : []
  filters.push({
    id: 'itemId',
    value: itemId,
    variant: 'select',
    operator: 'eq',
  })
  next.set(FILTERS_KEY, JSON.stringify(filters))
  return next
}

/** Where an inventory or product row action sends staff to see its history. */
export function stockHistorySearch(item: { id: string; name: string }) {
  return { [ITEM_KEY]: item.id, [ITEM_NAME_KEY]: item.name }
}

/** A signed quantity as staff read it: "+5", "−2.5". */
export function formatChange(value: number): string {
  const magnitude = Math.abs(value).toLocaleString('en-US', {
    maximumFractionDigits: 2,
  })
  return value > 0 ? `+${magnitude}` : value < 0 ? `−${magnitude}` : '0'
}
