import { isMoney } from '@/lib/money'
import type { DesignOption } from '@/features/design-options/types/design-option'
import type { InvoiceOrderDraft } from '../types/invoice-form'
import type { Material } from '../types/materials'
import { DESIGN_SLOTS } from './design-slots'

export interface UrgentChargeRule {
  amount: number
  unit: 'amount' | 'percent'
}

export function calculateUrgentCharge(
  price: number | '',
  rule: UrgentChargeRule | null | undefined,
): number | '' {
  if (!isMoney(price) || !rule || !isMoney(rule.amount) || rule.amount <= 0)
    return ''
  const raw =
    rule.unit === 'percent' ? (price * rule.amount) / 100 : rule.amount
  const charge = Math.round(raw * 100) / 100
  return isMoney(charge) && charge > 0 ? charge : ''
}

// Shared ranges for every material. Keep in sync with the two constants in
// backend/src/features/pricing/service.rs. Boundaries belong to normal.
export const JUNIOR_BELOW_METRES = 3
export const LARGE_ABOVE_METRES = 4

export type PricingTier = 'junior' | 'normal' | 'large'

export function pricingTier(quantity: number): PricingTier {
  return quantity < JUNIOR_BELOW_METRES
    ? 'junior'
    : quantity > LARGE_ABOVE_METRES
      ? 'large'
      : 'normal'
}

export interface GarmentPrice {
  tier: PricingTier | null
  base: number
  designCost: number
  total: number
}

/** Price known fabric and design choices, returning null when pricing is unavailable. */
export function calculateGarmentPrice(
  order: InvoiceOrderDraft,
  material: Material | null,
  options: DesignOption[],
  customerMaterialBasePrice: number | null = null,
): GarmentPrice | null {
  if (order.materialSource === 'unknown') return null
  if (
    order.materialAmount === '' ||
    !isMoney(order.materialAmount) ||
    order.materialAmount < 0.01
  )
    return null
  const tier =
    order.materialSource === 'shop' ? pricingTier(order.materialAmount) : null
  const tierPrice = tier
    ? material?.id === order.materialId
      ? material[`${tier}Price`]
      : null
    : null
  // A package's price covers its fabric, so an "Any fabric" package can take
  // one with no catalog price; it just weighs nothing in the package split.
  const packagedUnpriced =
    tier !== null &&
    !!order.packageKey &&
    material?.id === order.materialId &&
    tierPrice === null
  const base = tier
    ? packagedUnpriced
      ? 0
      : tierPrice
    : order.customerMaterialBasePrice !== ''
      ? order.customerMaterialBasePrice
      : customerMaterialBasePrice
  if (!isMoney(base) || (!tier && base <= 0)) return null
  let designCost = 0
  for (const [field, category] of Object.entries(DESIGN_SLOTS)) {
    const slug = order[field as keyof typeof DESIGN_SLOTS]
    if (!slug) continue
    const option = options.find(
      (item) => item.category === category && item.slug === slug,
    )
    if (!option || !isMoney(option.cost)) return null
    designCost += option.cost
  }
  designCost = Math.round(designCost * 100) / 100
  const total = Math.round((base + designCost) * 100) / 100
  return isMoney(total) ? { tier, base, designCost, total } : null
}

// Compare only inputs that determine the automatic charge. Notes, measurements,
// descriptions and stock locations can change without repricing the order.
export function preservesOriginalOrderPricing(
  order: InvoiceOrderDraft,
): boolean {
  if (!order.originalOrderId || !order.originalPricing) return false
  const original = order.originalPricing.inputs
  return Object.keys(original).every((field) => {
    const key = field as keyof typeof original
    if (key === 'materialId' && order.materialSource === 'customer') return true
    // Blank keeps whatever tailoring price was saved.
    if (key === 'customerMaterialBasePrice' && order[key] === '') return true
    return order[key] === original[key]
  })
}
