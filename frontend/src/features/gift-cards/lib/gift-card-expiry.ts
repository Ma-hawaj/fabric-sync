/** How long a newly sold gift card stays valid unless staff change it. */
export const DEFAULT_GIFT_CARD_VALIDITY_MONTHS = 3

/**
 * The expiry date a new gift card is prefilled with: three months from `from`
 * (today by default), as a local ISO date. A day the target month doesn't have
 * clamps to its last day, so 30 November gives 28/29 February, not 2 March.
 * Staff can still clear the field for a card that never expires.
 */
export function defaultGiftCardExpiry(from: Date = new Date()): string {
  const year = from.getFullYear()
  const month = from.getMonth() + DEFAULT_GIFT_CARD_VALIDITY_MONTHS
  const lastDay = new Date(year, month + 1, 0).getDate()
  const target = new Date(year, month, Math.min(from.getDate(), lastDay))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`
}
