import { CURRENCY } from '@/lib/currency'

/** A size or colour an "any variant of" item can be sold as. */
export interface PackageVariant {
  productId: string
  name: string
  unitPrice: number
}

/** One of the products or families a choice lets staff pick from. */
export interface PackageOption {
  productId: string | null
  familyId: string | null
  name: string
}

/**
 * One item of a package: an exact product (`productId`), any variant of a
 * product family (`familyId`), or a choice between several of either
 * (`options`). The last two are picked, per piece, when the package is sold.
 */
export interface PackageProduct {
  id: string
  productId: string | null
  familyId?: string | null
  options?: PackageOption[]
  /** The product's, the family's, or a choice's "Cap or Shemagh (any size)". */
  name: string
  quantity: number
  unitPrice: number | null
  /** The products still sold it can be picked from; empty for an exact one. */
  variants?: PackageVariant[]
}

/** Thobe fabrics qualify by normal price; `null` leaves that end open. */
export interface FabricPriceRange {
  minFabricPrice: number | null
  maxFabricPrice: number | null
}

/** Shape of GET /packages — products and thobes sold together at one price. */
export interface Package extends FabricPriceRange {
  id: string
  name: string
  price: number
  thobeCount: number
  isActive: boolean
  products: PackageProduct[]
}

/** Mirrors `FabricPriceRange::allows` on the server, which has the last word. */
export function fabricInRange(
  { minFabricPrice: min, maxFabricPrice: max }: FabricPriceRange,
  normalPrice: number | null,
): boolean {
  if (min === null && max === null) return true
  if (normalPrice === null) return false
  return (
    (min === null || normalPrice >= min) && (max === null || normalPrice <= max)
  )
}

export function fabricRangeLabel({
  minFabricPrice: min,
  maxFabricPrice: max,
}: FabricPriceRange): string {
  const money = (value: number) => `${CURRENCY} ${value.toFixed(2)}`
  if (min !== null && max !== null) {
    return `fabric ${money(min)} to ${money(max)}`
  }
  if (min !== null) return `fabric from ${money(min)}`
  if (max !== null) return `fabric up to ${money(max)}`
  return 'any fabric'
}

/** "1 thobe, 2 × Ghutra" — for tables and pickers. */
export function packageContents(
  item: FabricPriceRange & {
    thobeCount: number
    products: Array<{
      name: string
      quantity: number
      familyId?: string | null
    }>
  },
): string {
  const parts = item.products.map(
    (line) =>
      `${line.quantity} × ${line.familyId ? `${line.name} (any size)` : line.name}`,
  )
  if (item.thobeCount > 0) {
    const noun = item.thobeCount === 1 ? 'thobe' : 'thobes'
    parts.unshift(`${item.thobeCount} ${noun} (${fabricRangeLabel(item)})`)
  }
  return parts.join(', ')
}
