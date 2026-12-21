import { describe, expect, it } from 'vitest'

import { getColumnFilterOperators, getFilterOperators } from './data-table'
import { searchColumn } from './search-column'

describe('getColumnFilterOperators', () => {
  it("offers a variant's every operator when the column names none", () => {
    expect(getColumnFilterOperators('text')).toEqual(getFilterOperators('text'))
  })

  it('narrows the All fields search to what the server answers', () => {
    const allowed = searchColumn('').meta.operators
    expect(
      getColumnFilterOperators('text', allowed).map(({ value }) => value),
    ).toEqual(['iLike', 'notILike', 'eq', 'ne'])
  })
})
