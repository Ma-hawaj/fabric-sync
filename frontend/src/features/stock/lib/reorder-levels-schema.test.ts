import { describe, expect, it } from 'vitest'
import type { Location } from '@/features/locations/types/location'
import {
  changedReorderLevels,
  createReorderLevelsForm,
  reorderLevelsSchema,
} from './reorder-levels-schema'
import type { ReorderLevelsFormValues } from './reorder-levels-schema'

const location = (id: string, name: string, extra: Partial<Location> = {}) => ({
  id,
  name,
  isActive: true,
  holdsStock: true,
  producesOrders: false,
  receivesOrders: false,
  ...extra,
})

const LOCATIONS: Location[] = [
  location('a', 'Warehouse'),
  location('b', 'Shop'),
  location('c', 'Retired', { isActive: false }),
  location('d', 'Pickup', { holdsStock: false }),
]

const STOCK = [{ locationId: 'a', location: 'Warehouse', reorderLevel: 5 }]

function firstIssue(values: ReorderLevelsFormValues) {
  const result = reorderLevelsSchema.safeParse(values)
  return result.success ? null : result.error.issues[0]
}

describe('reorder levels form', () => {
  it('lists stocked locations plus every active stock location', () => {
    const form = createReorderLevelsForm(STOCK, LOCATIONS)
    expect(form.levels.map((row) => [row.location, row.reorderLevel])).toEqual([
      ['Warehouse', 5],
      ['Shop', ''],
    ])
  })

  it('refuses to save when nothing changed', () => {
    const issue = firstIssue(createReorderLevelsForm(STOCK, LOCATIONS))
    expect(issue?.message).toMatch(/change at least one/i)
    expect(issue?.path).toEqual(['levels'])
  })

  it('rejects negative levels on the row', () => {
    const form = createReorderLevelsForm(STOCK, LOCATIONS)
    form.levels[1].reorderLevel = -2
    const issue = firstIssue(form)
    expect(issue?.message).toMatch(/0 or more/i)
    expect(issue?.path).toEqual(['levels', 1, 'reorderLevel'])
  })

  it('sends only changed rows, a cleared one as null', () => {
    const form = createReorderLevelsForm(STOCK, LOCATIONS)
    form.levels[0].reorderLevel = ''
    form.levels[1].reorderLevel = 2.5
    expect(reorderLevelsSchema.safeParse(form).success).toBe(true)
    expect(changedReorderLevels(form)).toEqual([
      { locationId: 'a', reorderLevel: null },
      { locationId: 'b', reorderLevel: 2.5 },
    ])
  })
})
