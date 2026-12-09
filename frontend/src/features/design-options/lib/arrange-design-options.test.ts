import { describe, expect, it } from 'vitest'
import {
  arrangeCategory,
  reconcileDraft,
  reorderIds,
  sameOrder,
} from './arrange-design-options'
import type { DesignOption } from '../types/design-option'

function option(
  id: string,
  sortOrder: number,
  overrides: Partial<DesignOption> = {},
): DesignOption {
  return {
    id,
    category: 'neck',
    slug: id,
    label: id.toUpperCase(),
    cost: 0,
    sortOrder,
    isActive: true,
    isDefault: false,
    hasImage: false,
    imageUrl: `/design-options/${id}/image?v=1`,
    ...overrides,
  }
}

describe('arrangeCategory', () => {
  it('splits one category into active and retired, in catalog order', () => {
    const { active, retired } = arrangeCategory(
      [
        option('c', 3),
        option('b', 1, { label: 'B' }),
        option('a', 1, { label: 'A' }),
        option('r', 2, { isActive: false }),
        option('s', 1, { category: 'sleeve' }),
      ],
      'neck',
    )
    expect(active.map((o) => o.id)).toEqual(['a', 'b', 'c'])
    expect(retired.map((o) => o.id)).toEqual(['r'])
  })
})

describe('reorderIds', () => {
  it('sends the arranged active options first, then the retired ones', () => {
    expect(
      reorderIds(['c', 'a'], [option('r', 1, { isActive: false })]),
    ).toEqual(['c', 'a', 'r'])
  })
})

describe('reconcileDraft', () => {
  it('drops options that left and appends ones that arrived', () => {
    expect(
      reconcileDraft(
        ['c', 'gone', 'a'],
        [option('a', 1), option('c', 2), option('new', 3)],
      ),
    ).toEqual(['c', 'a', 'new'])
  })
})

describe('sameOrder', () => {
  it('compares order, not just membership', () => {
    expect(sameOrder(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameOrder(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(sameOrder(['a'], ['a', 'b'])).toBe(false)
  })
})
