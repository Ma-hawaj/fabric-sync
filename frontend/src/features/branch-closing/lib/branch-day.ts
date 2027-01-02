import { parseFilterDate } from '@/lib/filter-date'
import { ApiError } from '@/lib/api'
import type {
  BranchDayReport,
  ClosingActivity,
  ClosingComparison,
  ClosingCounts,
} from '../types/branch-closing'

/** Counts are kept to the fils, so sums are done on whole fils. */
export const toFils = (value: number) => Math.round(value * 1000)
export const fromFils = (value: number) => value / 1000

export function canWrite(report: BranchDayReport): boolean {
  return !report.closure && report.date <= report.businessDate
}

export function isLate(report: BranchDayReport): boolean {
  return report.date < report.businessDate
}

export function dayStatus(report: BranchDayReport): string {
  if (report.closure) return report.closure.late ? 'Closed late' : 'Closed'
  if (report.date > report.businessDate) return 'Not started'
  if (!report.opening) return 'Opening cash not recorded'
  return isLate(report) ? 'Not closed yet' : 'Open'
}

/** The same arithmetic the server does when the day is closed. */
export function compareCounts(
  report: BranchDayReport,
  counts: ClosingCounts,
): ClosingComparison {
  const actuals = {
    cash: counts.actualCash,
    benefit: counts.actualBenefit,
    card: counts.actualCard,
  }
  const lines = (['cash', 'benefit', 'card'] as const).map((method) => {
    const tender = report.tenders.find((entry) => entry.method === method)
    const recorded = toFils(tender?.net ?? 0)
    const expected =
      method === 'cash'
        ? toFils(report.opening?.amount ?? 0) +
          recorded -
          toFils(tender?.expenses ?? 0) +
          toFils(counts.cashAdded) -
          toFils(counts.cashRemoved)
        : recorded
    const actual = toFils(actuals[method])
    return {
      method,
      recorded: fromFils(recorded),
      expected: fromFils(expected),
      actual: fromFils(actual),
      difference: fromFils(actual - expected),
    }
  })
  return {
    lines,
    matched:
      report.summary.unknownMethodCount === 0 &&
      lines.every((line) => line.difference === 0),
  }
}

const METHOD_LABELS: Partial<Record<string, string>> = {
  cash: 'Cash',
  benefit: 'Benefit',
  card: 'Card',
  coupon: 'Coupon',
  gift_card: 'Gift card',
}

export function methodLabel(method: string | null): string {
  return METHOD_LABELS[method ?? ''] ?? 'Method not recorded'
}

/** Sales and credits move no money, so they have no method to name. */
export function activityMethod(event: ClosingActivity): string {
  return event.kind === 'sale' || event.kind === 'credit'
    ? '—'
    : methodLabel(event.method)
}

export function activityLabel(event: ClosingActivity): string {
  switch (event.kind) {
    case 'sale':
      return event.invoiceKind === 'repair'
        ? 'Repair invoice issued'
        : 'Invoice issued'
    case 'payment':
      return event.invoiceKind === 'repair' ? 'Repair payment' : 'Payment'
    case 'credit':
      return 'Return or cancellation credit'
    case 'refund':
      return 'Refund paid'
    case 'gift_card_redemption':
      return 'Gift card redeemed'
  }
}

export function invoiceLabel(
  event: Pick<ClosingActivity, 'invoiceKind' | 'invoiceNumber'>,
): string {
  return `${event.invoiceKind === 'repair' ? 'REP' : 'INV'}-${event.invoiceNumber}`
}

export function formatBhd(value: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  })
}

export function differenceLabel(difference: number): string {
  if (difference === 0) return 'Matches'
  return `${formatBhd(Math.abs(difference))} ${difference > 0 ? 'over' : 'short'}`
}

export function formatMoment(value: string, timezone: string): string {
  return new Date(value).toLocaleString('en-GB', {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function formatTime(value: string, timezone: string): string {
  return new Date(value).toLocaleTimeString('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** A business day has no time zone, so it is written from its own parts. */
export function formatDay(date: string): string {
  return (
    parseFilterDate(date)?.toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }) ?? date
  )
}

export function isReportDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Boolean(parseFilterDate(value))
}

export interface SummaryRow {
  label: string
  value: number
  count?: boolean
}

export function summaryRows({ summary }: BranchDayReport): SummaryRow[] {
  return [
    { label: 'Invoices issued', value: summary.invoiceCount, count: true },
    { label: 'Invoice total (incl. VAT)', value: summary.invoiceTotal },
    { label: 'Taxable amount', value: summary.taxableAmount },
    { label: 'VAT', value: summary.vatAmount },
    { label: 'Gift cards sold', value: summary.giftCardSales },
    { label: 'Return and cancellation credits', value: summary.credits },
    { label: 'Gift cards redeemed', value: summary.giftCardRedemptions },
    { label: 'Refunded to gift cards', value: summary.giftCardRefunds },
  ]
}

/** What each later change did, worded for the report. */
export function describeChange({
  before,
  after,
}: BranchDayReport['laterChanges'][number]): string {
  const amount = (event: ClosingActivity) =>
    event.kind === 'sale' || event.kind === 'credit'
      ? `BHD ${formatBhd(event.amount)}`
      : `BHD ${formatBhd(event.amount)} ${methodLabel(event.method)}`
  if (before && after) return `${amount(before)} is now ${amount(after)}`
  if (after) return `${amount(after)} added`
  return before ? `${amount(before)} no longer counts here` : ''
}

/**
 * The server's own words when a branch can't take money right now: it has
 * closed for the day, or must record its opening cash first. Null for any
 * other failure, so callers keep their usual message.
 */
export function branchDayMessage(error: unknown): string | null {
  return error instanceof ApiError &&
    error.status === 409 &&
    error.message.includes('Branch Closing page')
    ? error.message
    : null
}
