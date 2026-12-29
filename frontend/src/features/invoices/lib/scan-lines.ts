import { fabricInRange } from '@/features/packages/types/package'
import type { Product } from '@/features/products/types/product'
import type { Material } from '../types/materials'
import { materialStockAvailable } from '../types/materials'
import {
  createEmptyCustomer,
  createEmptyMaterialLine,
  createEmptyOrder,
  createEmptyProductLine,
} from '../types/invoice-form'
import type {
  InvoiceCustomerDraft,
  InvoiceMaterialDraft,
  InvoiceOrderDraft,
  InvoicePackageDraft,
  InvoiceProductDraft,
} from '../types/invoice-form'
import type { DesignDefaults } from './design-slots'

export interface ScannedLines<T> {
  lines: T[]
  /** The line the scan landed on. */
  index: number
  /** `merged`: an existing line absorbed it; `added`: a line was filled or appended. */
  outcome: 'merged' | 'added'
}

/** Nothing left to sell; `stock` is what there was, all of it already taken. */
export interface ScanUnavailable {
  outcome: 'unavailable'
  stock: number
}

interface ScanProductOptions {
  /** Where products are sold from by default, if there is one. */
  defaultLocationId?: string
  /** An edited invoice's saved lines, whose stock saving hands back first. */
  held?: readonly InvoiceProductDraft[]
}

const units = (line: InvoiceProductDraft) =>
  typeof line.quantity === 'number' ? line.quantity : 0

/**
 * Put a scanned product on the invoice. Scanning the same product again
 * counts another unit on its latest line whose location still has one. Once
 * those are used up it starts a line at another location, and it refuses the
 * scan when no location has any left.
 *
 * A new line fills a blank one staff already added, or is appended. It is
 * sold from the blank line's location, else the previous line's, else the
 * default, whichever has the product; with none of those it is left for staff
 * to choose. A filled line gets a fresh key so its block remounts and picks
 * up the product the way a picker selection would.
 */
export function addScannedProduct(
  lines: readonly InvoiceProductDraft[],
  product: Product,
  { defaultLocationId, held = [] }: ScanProductOptions = {},
): ScannedLines<InvoiceProductDraft> | ScanUnavailable {
  const stockAt = new Map<string, number>()
  const addStock = (locationId: string, quantity: number) =>
    stockAt.set(locationId, (stockAt.get(locationId) ?? 0) + quantity)
  for (const stock of product.locations) {
    addStock(stock.locationId, Math.max(0, stock.quantity))
  }
  for (const line of held) {
    if (line.productId === product.id) addStock(line.branchId, units(line))
  }

  const own = lines.filter((line) => line.productId === product.id)
  const total = [...stockAt.values()].reduce((sum, n) => sum + n, 0)
  const taken = own.reduce((sum, line) => sum + units(line), 0)
  if (total - taken < 1) return { outcome: 'unavailable', stock: total }

  const hasSpare = (locationId: string) =>
    own
      .filter((line) => line.branchId === locationId)
      .reduce(
        (left, line) => left - units(line),
        stockAt.get(locationId) ?? 0,
      ) >= 1

  const existing = lines.reduce(
    (latest, line, i) =>
      line.productId === product.id &&
      // A line with no location yet can still be sold from any of them.
      (!line.branchId || hasSpare(line.branchId))
        ? i
        : latest,
    -1,
  )
  if (existing !== -1) {
    return {
      lines: lines.map((line, i) =>
        i === existing ? { ...line, quantity: units(line) + 1 } : line,
      ),
      index: existing,
      outcome: 'merged',
    }
  }

  const isBlank = (line: InvoiceProductDraft) => line.productId === ''
  const branchId = [
    lines.find(isBlank)?.branchId,
    lines.at(-1)?.branchId,
    defaultLocationId,
  ].find((id) => id && hasSpare(id))
  const filled: InvoiceProductDraft = {
    ...createEmptyProductLine(branchId),
    productId: product.id,
    // One product keeps one price, including one staff typed over.
    unitPrice: own.at(-1)?.unitPrice || product.unitPrice,
  }
  return placeLine(lines, filled, isBlank)
}

export interface ScannedOrder {
  customers: InvoiceCustomerDraft[]
  customerIndex: number
  orderKey: string
  /** `filled`: an order waiting for its fabric took it; `added`: a new order did. */
  outcome: 'filled' | 'added'
  /**
   * The package whose thobe was still waiting for a fabric but can't take this
   * one, so staff can be told it is charged separately.
   */
  outsidePackage?: string
}

interface ScanOrderOptions {
  /** The order open on the form, which the scan goes to first. */
  activeOrderKey?: string | null
  packages?: readonly InvoicePackageDraft[]
  designDefaults?: DesignDefaults
}

/**
 * Put a scanned fabric on a tailoring order: the open one if it has no fabric
 * yet, else the same customer's first order without one, else a new order for
 * that customer. An order that already has a fabric is never changed, so
 * scanning the same fabric twice makes two orders. With no order open, the
 * last customer is the one being served.
 */
export function addScannedOrder(
  customers: InvoiceCustomerDraft[],
  material: Material,
  { activeOrderKey, packages = [], designDefaults = {} }: ScanOrderOptions = {},
): ScannedOrder | ScanUnavailable {
  if (!material.locations.some(materialStockAvailable)) {
    return { outcome: 'unavailable', stock: 0 }
  }
  const blocks = customers.length
    ? customers
    : [{ ...createEmptyCustomer(designDefaults), orders: [] }]
  const activeCustomer = blocks.findIndex((customer) =>
    customer.orders.some((order) => order.key === activeOrderKey),
  )
  const customerIndex =
    activeCustomer === -1 ? blocks.length - 1 : activeCustomer
  const { orders } = blocks[customerIndex]

  const packageOf = (order: InvoiceOrderDraft) =>
    packages.find((item) => item.key === order.packageKey)
  const covered = (order: InvoiceOrderDraft) => {
    if (!order.packageKey) return true
    const item = packageOf(order)
    return (
      !!item &&
      (item.keptMaterialIds.includes(material.id) ||
        fabricInRange(item, material.normalPrice))
    )
  }
  const waiting = orders.filter(
    (order) => order.materialSource === 'shop' && !order.materialId,
  )
  const open = waiting.filter(covered)
  const target =
    open.find((order) => order.key === activeOrderKey) ?? open.at(0)
  const refused = waiting.find((order) => !covered(order))

  const order: InvoiceOrderDraft = {
    ...(target ?? createEmptyOrder(designDefaults)),
    materialId: material.id,
    // The order's card picks the location from those that stock this fabric.
    materialLocationId: '',
  }
  return {
    customers: blocks.map((customer, index) =>
      index === customerIndex
        ? {
            ...customer,
            orders: target
              ? orders.map((item) => (item === target ? order : item))
              : [...orders, order],
          }
        : customer,
    ),
    customerIndex,
    orderKey: order.key,
    outcome: target ? 'filled' : 'added',
    outsidePackage:
      refused && !order.packageKey ? packageOf(refused)?.name : undefined,
  }
}

/**
 * Put a scanned fabric on the invoice to be sold by length, without a
 * tailoring order. Fabric sells by length, so a second
 * scan of the same material doesn't add a metre: it points at the existing
 * line, where staff enter the quantity. Its block picks the location.
 */
export function addScannedMaterial(
  lines: readonly InvoiceMaterialDraft[],
  material: Material,
): ScannedLines<InvoiceMaterialDraft> | ScanUnavailable {
  const existing = lines.findIndex((line) => line.materialId === material.id)
  if (existing !== -1) {
    return { lines: [...lines], index: existing, outcome: 'merged' }
  }
  if (!material.locations.some(materialStockAvailable)) {
    return { outcome: 'unavailable', stock: 0 }
  }

  const filled: InvoiceMaterialDraft = {
    ...createEmptyMaterialLine(),
    materialId: material.id,
  }
  return placeLine(lines, filled, (line) => line.materialId === '')
}

function placeLine<T>(
  lines: readonly T[],
  filled: T,
  isBlank: (line: T) => boolean,
): ScannedLines<T> {
  const blank = lines.findIndex(isBlank)
  if (blank !== -1) {
    return {
      lines: lines.map((line, i) => (i === blank ? filled : line)),
      index: blank,
      outcome: 'added',
    }
  }
  return { lines: [...lines, filled], index: lines.length, outcome: 'added' }
}
