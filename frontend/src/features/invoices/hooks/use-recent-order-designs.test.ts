import { describe, expect, it } from 'vitest'

import { recentDesigns } from './use-recent-order-designs'

const order = (
  orderNumber: number,
  designs: { thobeType?: string | null; collar?: string | null } = {},
) => ({
  orderNumber,
  invoiceDate: '2026-03-02',
  thobeType: null,
  collar: null,
  sleeve: null,
  fPocket: null,
  sPocket: null,
  patti: null,
  emd: null,
  ...designs,
})

describe('recentDesigns', () => {
  it('keeps the newest order of each different design', () => {
    const found = recentDesigns([
      order(50, { thobeType: 'saudi', collar: 'round' }),
      order(49, { thobeType: 'saudi', collar: 'round' }),
      order(48, { thobeType: 'saudi', collar: 'square' }),
      order(47, { thobeType: 'saudi', collar: 'round' }),
    ])
    expect(found.map((design) => design.orderNumber)).toEqual([50, 48])
  })

  it('skips orders with no designs and stops at the limit', () => {
    const found = recentDesigns([
      order(9),
      order(8, { collar: 'a' }),
      order(7, { collar: 'b' }),
      order(6, { collar: 'c' }),
      order(5, { collar: 'd' }),
    ])
    expect(found.map((design) => design.orderNumber)).toEqual([8, 7, 6])
  })
})
