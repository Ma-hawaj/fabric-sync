import type {
  ExtendedColumnFilter,
  ExtendedColumnSort,
  FilterOperator,
  FilterVariant,
} from '@/types/data-table'

/**
 * Quick-filter presets for a server-side data table. A preset is nothing but
 * a saved set of ordinary table filters plus a sort: applying one writes those
 * into the URL exactly as the rule builder would, so the server needs no
 * notion of presets, links and the back button keep working, and staff can
 * adjust a preset after picking it.
 *
 * Dates are written as concrete days when a preset is applied, so a page left
 * open past midnight shows its preset as edited and Reset brings it up to date.
 */

/** What a non-zero count means: drives the count bubble's colour. */
export type PresetTone = 'neutral' | 'danger' | 'warning' | 'success'

export interface PresetRule {
  /** A column id on the table (not always a key of the row type). */
  id: string
  value: string | string[]
  variant: FilterVariant
  operator: FilterOperator
}

export interface TablePreset {
  id: string
  label: string
  tone: PresetTone
  rules: (today: Date) => PresetRule[]
  sort: { id: string; desc: boolean }[]
}

type Sort = { id: string; desc: boolean }

const PREFIX = 'preset:'

/** The preset's rules as table filter state, tagged with where they came from. */
export function presetFilters<TData>(
  preset: TablePreset,
  today: Date,
): ExtendedColumnFilter<TData>[] {
  return preset.rules(today).map((rule, index) => ({
    ...rule,
    id: rule.id as ExtendedColumnFilter<TData>['id'],
    filterId: `${PREFIX}${preset.id}:${index}`,
  }))
}

export function presetSort<TData>(
  preset: TablePreset,
): ExtendedColumnSort<TData>[] {
  return preset.sort as ExtendedColumnSort<TData>[]
}

function sameSort(current: Sort[], expected: Sort[]) {
  return (
    current.length === expected.length &&
    current.every(
      (sort, index) =>
        sort.id === expected[index].id && sort.desc === expected[index].desc,
    )
  )
}

function ruleKey({
  id,
  operator,
  value,
}: Pick<PresetRule, 'id' | 'operator' | 'value'>) {
  const values = Array.isArray(value) ? value : [value]
  // Order doesn't matter for list operators, but it does for a range's bounds.
  const normalized =
    operator === 'isBetween'
      ? values
      : [...values].sort((a, b) => a.localeCompare(b))
  return JSON.stringify([id, operator, normalized])
}

export type PresetMatch<TPreset extends TablePreset = TablePreset> =
  | { kind: 'all' }
  | { kind: 'preset'; preset: TPreset }
  | { kind: 'edited'; preset: TPreset }
  | { kind: 'custom' }

/**
 * Which preset, if any, the current filters are. A preset is on only when the
 * filters are exactly its rules for today (joined with "all rules"); filters
 * that started from a preset and were changed since are reported as edited, so
 * the bar can offer to reset them rather than silently dropping the selection.
 * Given the current sorting, a preset re-sorted since it was picked (Overdue
 * flipped to latest first) is reported as edited too.
 */
export function matchPreset<TPreset extends TablePreset>(
  filters: {
    id: string
    operator: FilterOperator
    value: string | string[]
    filterId: string
  }[],
  joinOperator: 'and' | 'or',
  today: Date,
  presets: TPreset[],
  sorting?: Sort[],
): PresetMatch<TPreset> {
  if (filters.length === 0) return { kind: 'all' }

  const current = filters.map(ruleKey).sort()
  if (joinOperator === 'and') {
    for (const preset of presets) {
      const expected = preset.rules(today).map(ruleKey).sort()
      if (
        expected.length === current.length &&
        expected.every((key, index) => key === current[index])
      ) {
        return sorting === undefined || sameSort(sorting, preset.sort)
          ? { kind: 'preset', preset }
          : { kind: 'edited', preset }
      }
    }
  }

  const origin = filters
    .map((filter) => filter.filterId)
    .find((filterId) => filterId.startsWith(PREFIX))
    ?.slice(PREFIX.length)
    .split(':')[0]
  const preset = presets.find((entry) => entry.id === origin)
  return preset ? { kind: 'edited', preset } : { kind: 'custom' }
}
