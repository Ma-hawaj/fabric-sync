import { CURRENCY } from '@/lib/currency'
import { canMarkInvoiceReady } from '@/features/notifications/readiness-controls'
import type { StatusTone } from '@/components/status-badge'
import type {
  InvoiceDetail,
  InvoiceLine,
  InvoiceParty,
} from '../types/invoice-detail'

const decimals = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
}).resolvedOptions().maximumFractionDigits
const plainFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: decimals,
  maximumFractionDigits: decimals,
})

/** An amount without its currency code, for columns that already name it. */
export function plainAmount(value: number): string {
  // A true minus sign lines up with the digits; Intl writes a hyphen.
  return plainFormatter.format(value).replace('-', '−')
}

/** `YYYY-MM-DD` is a calendar day, so it must not shift with the timezone. */
export function formatDay(value: string): string {
  return new Date(value).toLocaleDateString('en-US', {
    dateStyle: 'medium',
    ...(value.length === 10 && { timeZone: 'UTC' }),
  })
}

/** Family members may share a phone, and namesakes a name. */
export function customerKey(customer: InvoiceParty): string {
  return JSON.stringify([
    customer.customerNumber,
    customer.name,
    customer.mobileNo,
  ])
}

/** The status staff read first: production, then collection, then money. */
export function invoiceHeadline(detail: InvoiceDetail): {
  label: string
  tone: StatusTone
} {
  const { balanceDue, refundDue } = detail.totals
  if (detail.orderCount === 0) {
    if (detail.paymentStatus === 'paid')
      return { label: 'Paid', tone: 'success' }
    return detail.paymentStatus === 'partial'
      ? { label: 'Partially paid', tone: 'warning' }
      : { label: 'Unpaid', tone: 'danger' }
  }
  if (detail.collected) {
    if (balanceDue > 0)
      return { label: 'Collected, balance due', tone: 'warning' }
    if (refundDue > 0)
      return { label: 'Collected, refund due', tone: 'warning' }
    return { label: 'Collected and paid', tone: 'success' }
  }
  switch (detail.readinessStatus) {
    case 'ready':
      return {
        label:
          detail.collectionMethod === 'delivery'
            ? 'Ready for delivery'
            : 'Ready for pickup',
        tone: 'success',
      }
    case 'partially_ready':
      return { label: 'Partially ready', tone: 'warning' }
    default:
      return { label: 'In production', tone: 'info' }
  }
}

/** The one step the page puts forward; everything else is in the menu. */
export function nextStep(detail: InvoiceDetail): 'ready' | 'collect' | null {
  if (detail.orderCount === 0 || detail.collected) return null
  return canMarkInvoiceReady(detail.readinessStatus ?? 'in_progress')
    ? 'ready'
    : 'collect'
}

export interface GarmentProgress {
  title: string
  description: string
  total: number
  /** Garments ready or already collected. */
  done: number
}

export function garmentProgress(detail: InvoiceDetail): GarmentProgress | null {
  const total = detail.orderCount
  if (total === 0) return null
  const collected = Math.min(detail.collectedOrderCount, total)
  const ready = detail.readyOrderCount ?? 0
  const garments = total === 1 ? 'garment' : 'garments'
  const count = (n: number, state: string) =>
    n < total
      ? `${n} of ${total} garments ${state}`
      : total === 1
        ? `Garment ${state}`
        : `All ${total} ${garments} ${state}`

  let title = count(ready, 'ready')
  if (detail.collected) title = count(total, 'collected')
  else if (collected > 0)
    title = `${count(collected, 'collected')}${ready > 0 ? `, ${ready} ready` : ''}`

  const delivery = detail.collectionMethod === 'delivery'
  const place = delivery
    ? 'Delivery'
    : detail.branchName
      ? `Pickup at ${detail.branchName}`
      : 'Pickup'
  const when =
    detail.collected && detail.lastCollectedAt
      ? `, ${formatDay(detail.lastCollectedAt)}`
      : detail.targetDate
        ? `, due ${formatDay(detail.targetDate)}`
        : ''
  return {
    title,
    description: place + when,
    total,
    done: detail.collected ? total : Math.min(collected + ready, total),
  }
}

export interface LineGroup {
  key: string
  /** Who the lines are for; null on items sold with no one named. */
  customer: InvoiceParty | null
  lines: InvoiceLine[]
}

/**
 * Lines grouped by the person they are for. A retail sale names its buyer on
 * the invoice rather than the lines, so unnamed lines belong to the buyer.
 */
export function groupLines(detail: InvoiceDetail): LineGroup[] {
  const groups = new Map<string, LineGroup>()
  const add = (customer: InvoiceParty | null) => {
    const key = customer ? customerKey(customer) : ''
    const group = groups.get(key) ?? { key, customer, lines: [] }
    groups.set(key, group)
    return group
  }
  // Listed even if every line names someone else: this is the page's only
  // place for the buyer's phone and address.
  if (detail.buyer) add(detail.buyer)
  for (const line of detail.lines) {
    add(line.customer ?? detail.buyer).lines.push(line)
  }
  // Items with no one named go last.
  return [...groups.values()].sort(
    (a, b) => Number(a.customer === null) - Number(b.customer === null),
  )
}
