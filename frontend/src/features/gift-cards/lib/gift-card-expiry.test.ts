import { describe, expect, it } from 'vitest'
import { defaultGiftCardExpiry } from './gift-card-expiry'

describe('defaultGiftCardExpiry', () => {
  it.each([
    [new Date(2026, 11, 11), '2027-03-11'],
    [new Date(2026, 0, 15), '2026-04-15'],
    [new Date(2026, 10, 30), '2027-02-28'],
    [new Date(2027, 10, 30), '2028-02-29'],
    [new Date(2026, 4, 31), '2026-08-31'],
  ])('is three months after %s', (from, expected) => {
    expect(defaultGiftCardExpiry(from)).toBe(expected)
  })
})
