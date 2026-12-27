import { createEmptyOrder } from '../types/invoice-form'
import type { InvoiceOrderDraft } from '../types/invoice-form'
import { DESIGN_SLOTS } from './design-slots'
import type { DesignSlotField } from './design-slots'

// An order can be cut from several materials: the same design in, say, a
// white and a grey fabric. Each extra material is an ordinary order draft
// (so pricing, stock, production and the API treat it like any other) that
// points at the order it belongs to through `linkedToKey`, takes that order's
// designs, and is shown inside its card. These helpers keep the grouping in
// one place for the order cards and the invoice summary.

const DESIGN_FIELDS = Object.keys(DESIGN_SLOTS) as DesignSlotField[]

export interface IndexedOrder {
  order: InvoiceOrderDraft
  /** The draft's position in the customer's `orders` array. */
  index: number
}

export interface OrderGroup {
  lead: IndexedOrder
  /** The lead's other materials, in the order they were added. */
  materials: IndexedOrder[]
}

/**
 * A customer's orders grouped by design: each order that isn't another
 * order's material leads a group, in array order. A material whose lead is
 * gone (it can't normally be) is shown as an order of its own.
 */
export function groupOrders(orders: InvoiceOrderDraft[]): OrderGroup[] {
  const leads = new Set(
    orders.filter((order) => !order.linkedToKey).map((order) => order.key),
  )
  const groups: OrderGroup[] = []
  const byLead = new Map<string, OrderGroup>()
  orders.forEach((order, index) => {
    if (order.linkedToKey && leads.has(order.linkedToKey)) return
    const group = { lead: { order, index }, materials: [] }
    groups.push(group)
    byLead.set(order.key, group)
  })
  orders.forEach((order, index) => {
    if (order.linkedToKey && leads.has(order.linkedToKey))
      byLead.get(order.linkedToKey)?.materials.push({ order, index })
  })
  return groups
}

/** "Order 2", or "Order 2 · Material 3" for an order's third material. */
export function orderLabels(orders: InvoiceOrderDraft[]): Map<string, string> {
  const labels = new Map<string, string>()
  groupOrders(orders).forEach(({ lead, materials }, groupIndex) => {
    labels.set(lead.order.key, `Order ${groupIndex + 1}`)
    materials.forEach(({ order }, materialIndex) =>
      labels.set(
        order.key,
        `Order ${groupIndex + 1} · Material ${materialIndex + 2}`,
      ),
    )
  })
  return labels
}

/**
 * Another material for `lead`: its designs and fabric length (the customer's
 * size doesn't change with the fabric), with the fabric itself, where it is
 * made, its note and urgency left for this material.
 */
export function materialOrder(lead: InvoiceOrderDraft): InvoiceOrderDraft {
  const order = createEmptyOrder()
  for (const field of DESIGN_FIELDS) order[field] = lead[field]
  return {
    ...order,
    materialAmount: lead.materialAmount,
    linkedToKey: lead.key,
  }
}

/**
 * A whole copy of an order, as a new order of its own: not the saved order
 * an edit started from (so current pricing applies), not part of a package,
 * and not another order's material.
 */
export function duplicateOrder(order: InvoiceOrderDraft): InvoiceOrderDraft {
  return {
    ...order,
    key: crypto.randomUUID(),
    originalOrderId: undefined,
    originalPricing: undefined,
    packageKey: undefined,
    linkedToKey: undefined,
  }
}

/** The design fields where `order` differs from its lead, with the lead's values. */
export function designsToFollow(
  order: Pick<InvoiceOrderDraft, DesignSlotField>,
  lead: Pick<InvoiceOrderDraft, DesignSlotField>,
): Partial<Record<DesignSlotField, string>> {
  return Object.fromEntries(
    DESIGN_FIELDS.filter((field) => order[field] !== lead[field]).map(
      (field) => [field, lead[field]],
    ),
  )
}

/**
 * The `linkedToKey` each remaining material should have once the order at
 * `index` is removed: removing a lead makes its first other material the
 * lead, so the design group survives. Keyed by array index (before removal).
 */
export function relinksOnRemove(
  orders: InvoiceOrderDraft[],
  index: number,
): Map<number, string | undefined> {
  const removed = orders.at(index)
  const relinks = new Map<number, string | undefined>()
  if (!removed || removed.linkedToKey) return relinks
  const followers = orders
    .map((order, at) => ({ order, at }))
    .filter(({ order }) => order.linkedToKey === removed.key)
  const next = followers.at(0)
  if (!next) return relinks
  relinks.set(next.at, undefined)
  for (const { at } of followers.slice(1)) relinks.set(at, next.order.key)
  return relinks
}

/**
 * The orders as they are saved: each order followed by its other materials
 * (so they get consecutive order numbers and print together), each with the
 * `designGroup` that ties them. The group id is the lead's key — a UUID —
 * and an order with no other material has none.
 */
export function ordersForSaving(
  orders: InvoiceOrderDraft[],
): { order: InvoiceOrderDraft; designGroup: string | null }[] {
  return groupOrders(orders).flatMap(({ lead, materials }) => {
    const designGroup = materials.length > 0 ? lead.order.key : null
    return [lead, ...materials].map(({ order }) => ({ order, designGroup }))
  })
}

/**
 * The reverse, for an edit form: orders saved with the same `designGroup`
 * become one order again — the first is the lead and the rest link to it.
 * `groups[i]` is the saved group of `orders[i]`.
 */
export function linkDesignGroups(
  orders: InvoiceOrderDraft[],
  groups: (string | null | undefined)[],
): InvoiceOrderDraft[] {
  const leads = new Map<string, string>()
  return orders.map((order, index) => {
    const group = groups.at(index)
    if (!group) return order
    const lead = leads.get(group)
    if (!lead) {
      leads.set(group, order.key)
      return order
    }
    return { ...order, linkedToKey: lead }
  })
}

/** The lead of the design group `key` belongs to (itself when it leads one). */
function groupLeadKey(orders: InvoiceOrderDraft[], key: string): string {
  const group = groupOrders(orders).find(
    ({ lead, materials }) =>
      lead.order.key === key ||
      materials.some(({ order }) => order.key === key),
  )
  return group?.lead.order.key ?? key
}

/**
 * The orders `key` could take its designs from: one per other design group,
 * named by its order number, so a package thobe can follow a standalone order
 * or another thobe, and the other way round.
 */
export function designLinkTargets(
  orders: InvoiceOrderDraft[],
  key: string,
): { key: string; orderNumber: number; order: InvoiceOrderDraft }[] {
  const own = groupLeadKey(orders, key)
  return groupOrders(orders)
    .map(({ lead }, groupIndex) => ({
      key: lead.order.key,
      orderNumber: groupIndex + 1,
      order: lead.order,
    }))
    .filter((target) => target.key !== own)
}

/**
 * The `linkedToKey` changes, by array index, that make the order `key` follow
 * `targetKey`'s designs. An order other orders follow brings them along, so a
 * design group is never split.
 */
export function linksToFollow(
  orders: InvoiceOrderDraft[],
  key: string,
  targetKey: string,
): Map<number, string> {
  const lead = groupLeadKey(orders, targetKey)
  const changes = new Map<number, string>()
  if (lead === groupLeadKey(orders, key)) return changes
  orders.forEach((order, index) => {
    if (order.key === key || order.linkedToKey === key) changes.set(index, lead)
  })
  return changes
}

/**
 * Takes the orders `keys` out of their design groups (a package thobe moved
 * to another customer, or removed with its package): each loses its own link,
 * and the orders that followed one follow its next order instead.
 */
export function detachOrders(
  orders: InvoiceOrderDraft[],
  keys: Set<string>,
): InvoiceOrderDraft[] {
  let result = orders
  for (const key of keys) {
    const index = result.findIndex((order) => order.key === key)
    if (index < 0) continue
    const relinks = relinksOnRemove(result, index)
    result = result.map((order, at) => {
      if (at === index) return { ...order, linkedToKey: undefined }
      return relinks.has(at)
        ? { ...order, linkedToKey: relinks.get(at) }
        : order
    })
  }
  return result
}
