import type { DesignOption } from '@/features/design-options/types/design-option'

// The seven fixed order slots and the invoice form field each one writes.
// Shared by pricing, the invoice form's initial values, and the design pickers'
// default selection so a slot can't drift between them.
export const DESIGN_SLOTS = {
  thobeType: 'thob_type',
  fPocket: 'front_pocket',
  sPocket: 'side_pocket',
  collar: 'neck',
  sleeve: 'sleeve',
  patti: 'patti',
  emd: 'emd',
} as const

export type DesignSlotField = keyof typeof DESIGN_SLOTS

/** Each slot's name, in the order the order form shows the pickers. */
export const DESIGN_SLOT_LABELS: [DesignSlotField, string][] = [
  ['thobeType', 'Thob Type'],
  ['collar', 'Collar'],
  ['sleeve', 'Sleeve'],
  ['fPocket', 'Front Pocket'],
  ['sPocket', 'Side Pocket'],
  ['patti', 'Patti (Front Strip)'],
  ['emd', 'EMD'],
]
export type DesignDefaults = Partial<Record<DesignSlotField, string>>

/** The catalog's active defaults, keyed by the form field each one preselects. */
export function designDefaultsFromOptions(
  options: DesignOption[],
): DesignDefaults {
  const defaults: DesignDefaults = {}
  for (const [field, category] of Object.entries(DESIGN_SLOTS) as [
    DesignSlotField,
    string,
  ][]) {
    const option = options.find(
      (item) => item.category === category && item.isActive && item.isDefault,
    )
    if (option) defaults[field] = option.slug
  }
  return defaults
}

export type DesignValues = Record<DesignSlotField, string>

const SLOT_FIELDS = Object.keys(DESIGN_SLOTS) as DesignSlotField[]

/**
 * The seven design choices stored on a past order, as the form holds them: a
 * slot left blank is `''`, the same "Not specified" the pickers offer.
 */
export function designValuesFrom(
  order: Partial<Record<DesignSlotField, string | null | undefined>>,
): DesignValues {
  return Object.fromEntries(
    SLOT_FIELDS.map((field) => [field, order[field] ?? '']),
  ) as DesignValues
}

export function hasAnyDesign(values: DesignValues): boolean {
  return SLOT_FIELDS.some((field) => values[field] !== '')
}

export function sameDesigns(
  draft: Partial<Record<DesignSlotField, string>>,
  values: Partial<DesignValues>,
): boolean {
  return (Object.entries(values) as [DesignSlotField, string][]).every(
    ([field, value]) => (draft[field] ?? '') === value,
  )
}

function optionLabel(
  options: DesignOption[],
  category: string,
  slug: string,
): string {
  return (
    options.find(
      (option) => option.category === category && option.slug === slug,
    )?.label ?? slug
  )
}

/**
 * The part of a past order's design a new order can take: a blank slot, or an
 * option still offered. A retired option or a legacy free-text value can't be
 * picked on a new order, so its slot is left out (the draft keeps what it
 * has) and its label is listed in `unavailable`.
 */
export function usableDesigns(
  values: DesignValues,
  options: DesignOption[],
): {
  designs: Partial<DesignValues>
  unavailable: string[]
  /** Whether copying would choose anything: at least one option is offered. */
  copyable: boolean
} {
  const designs: Partial<DesignValues> = {}
  const unavailable: string[] = []
  for (const [field, slotLabel] of DESIGN_SLOT_LABELS) {
    const category = DESIGN_SLOTS[field]
    const slug = values[field]
    const offered =
      slug === '' ||
      options.some(
        (option) =>
          option.category === category &&
          option.slug === slug &&
          option.isActive,
      )
    if (offered) designs[field] = slug
    else
      unavailable.push(`${slotLabel} ${optionLabel(options, category, slug)}`)
  }
  const copyable = Object.values(designs).some((slug) => slug !== '')
  return { designs, unavailable, copyable }
}

/**
 * A short reading of a design, for a button's caption: each chosen option's
 * slot and label in picker order, skipping blank slots. A stored value the catalog no
 * longer knows (legacy free text) is shown as it was stored.
 */
export function describeDesigns(
  values: DesignValues,
  options: DesignOption[],
): string {
  return DESIGN_SLOT_LABELS.filter(([field]) => values[field] !== '')
    .map(
      ([field, slotLabel]) =>
        `${slotLabel} ${optionLabel(options, DESIGN_SLOTS[field], values[field])}`,
    )
    .join(' · ')
}
