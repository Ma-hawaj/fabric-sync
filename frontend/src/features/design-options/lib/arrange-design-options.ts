import type { DesignOption } from '../types/design-option'

/** Catalog order inside one picker; label breaks the ties positions used to leave. */
export function byCatalogOrder(a: DesignOption, b: DesignOption): number {
  return a.sortOrder - b.sortOrder || a.label.localeCompare(b.label)
}

export interface CategoryArrangement {
  /** What the picker shows, in order — the part staff drag. */
  active: DesignOption[]
  /** Hidden from pickers; kept after the active ones and not draggable. */
  retired: DesignOption[]
}

export function arrangeCategory(
  options: DesignOption[],
  category: string,
): CategoryArrangement {
  const inCategory = options
    .filter((option) => option.category === category)
    .sort(byCatalogOrder)
  return {
    active: inCategory.filter((option) => option.isActive),
    retired: inCategory.filter((option) => !option.isActive),
  }
}

/**
 * The PUT /design-options/order body's `ids`: the arranged active options,
 * then the retired ones in their current order. The server wants every
 * option in the category, so a restored option comes back where it was
 * relative to the other retired ones — after everything active.
 */
export function reorderIds(
  activeIds: readonly string[],
  retired: readonly DesignOption[],
): string[] {
  return [...activeIds, ...retired.map((option) => option.id)]
}

/**
 * Keeps an unsaved arrangement valid when the catalog refetches underneath
 * it: options retired or removed meanwhile drop out, and options added or
 * restored meanwhile join at the end, so Save always sends the live set.
 */
export function reconcileDraft(
  draft: readonly string[],
  active: readonly DesignOption[],
): string[] {
  const live = new Set(active.map((option) => option.id))
  const kept = draft.filter((id) => live.has(id))
  const keptSet = new Set(kept)
  return [
    ...kept,
    ...active.map((option) => option.id).filter((id) => !keptSet.has(id)),
  ]
}

export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}
