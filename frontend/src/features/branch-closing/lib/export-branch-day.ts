import { toCsv } from '@/lib/csv'
import type { CsvCell } from '@/lib/csv'
import { printHtmlDocument } from '@/lib/print-document'
import {
  activityLabel,
  activityMethod,
  dayStatus,
  describeChange,
  differenceLabel,
  formatBhd,
  formatDay,
  formatMoment,
  formatTime,
  invoiceLabel,
  methodLabel,
  summaryRows,
} from './branch-day'
import type { BranchDayReport, DayClosure } from '../types/branch-closing'

/** Turns a staff id into the name to print. */
export type StaffLookup = (userId: string | null) => string

interface ReportTable {
  title: string
  headers: string[]
  rows: CsvCell[][]
}

/**
 * The report as titled tables. The CSV and the printout are both written from
 * this, so they can't disagree. Numbers are BHD unless marked as a count.
 */
function reportTables(
  report: BranchDayReport,
  staff: StaffLookup,
): ReportTable[] {
  const { opening, closure, timezone } = report
  const moment = (value: string) => formatMoment(value, timezone)
  const closingTable = (title: string, saved: DayClosure): ReportTable => ({
    title,
    headers: ['Detail', 'Expected', 'Counted', 'Difference'],
    rows: [
      ...saved.comparison.lines.map((line) => [
        methodLabel(line.method),
        line.expected,
        line.actual,
        differenceLabel(line.difference),
      ]),
      ['Cash added', '', saved.counts.cashAdded, ''],
      [
        'Cash taken out',
        '',
        saved.counts.cashRemoved,
        saved.counts.removalReference,
      ],
    ],
  })
  const tables: ReportTable[] = [
    {
      title: 'Opening cash',
      headers: ['Amount', 'Recorded', 'By', 'Notes'],
      rows: opening
        ? [
            [
              opening.amount,
              moment(opening.recordedAt),
              staff(opening.recordedBy),
              opening.notes,
            ],
          ]
        : [],
    },
  ]
  if (closure) {
    tables.push(closingTable('Closing count', closure))
    if (report.laterChanges.length > 0) {
      tables.push({
        title: 'Changed after closing',
        headers: ['Invoice', 'Activity', 'Change'],
        rows: report.laterChanges.map((change) => {
          const event = change.after ?? change.before
          return [
            event && invoiceLabel(event),
            event && activityLabel(event),
            describeChange(change),
          ]
        }),
      })
    }
    if (report.revisedComparison) {
      tables.push({
        title: 'Closing count against the changed records',
        headers: ['Method', 'Expected', 'Counted', 'Difference'],
        rows: report.revisedComparison.lines.map((line) => [
          methodLabel(line.method),
          line.expected,
          line.actual,
          differenceLabel(line.difference),
        ]),
      })
    }
  }
  report.reopened.forEach((saved) =>
    tables.push(
      closingTable(
        `Earlier closing, reopened by ${staff(saved.reopenedBy)}: ${saved.reopenReason}`,
        saved,
      ),
    ),
  )
  tables.push(
    {
      title: 'Takings by method',
      headers: ['Method', 'Sales', 'Repairs', 'Refunds', 'Net', 'Expenses'],
      rows: report.tenders.map((tender) => [
        methodLabel(tender.method),
        tender.invoicePayments,
        tender.repairPayments,
        tender.refunds,
        tender.net,
        tender.expenses,
      ]),
    },
    {
      title: 'Sales',
      headers: ['Detail', 'Value'],
      rows: summaryRows(report).map(({ label, value, count }) => [
        label,
        count ? String(value) : value,
      ]),
    },
    {
      title: 'Expenses',
      headers: [
        'Reason',
        'Method',
        'Paid to',
        'Reference',
        'Recorded',
        'By',
        'Status',
        'Amount',
      ],
      rows: report.expenses.map((expense) => [
        expense.reason,
        methodLabel(expense.paymentType),
        expense.paidTo,
        expense.reference,
        moment(expense.recordedAt),
        staff(expense.recordedBy),
        expense.voidedAt
          ? `Voided by ${staff(expense.voidedBy)}: ${expense.voidReason}`
          : 'Paid',
        expense.amount,
      ]),
    },
    {
      title: 'Activity',
      headers: ['Time', 'Activity', 'Invoice', 'Method', 'Amount'],
      rows: report.activity.map((event) => [
        formatTime(event.occurredAt, timezone),
        activityLabel(event),
        invoiceLabel(event),
        activityMethod(event),
        event.amount,
      ]),
    },
  )
  return tables
}

/** Lines above the tables: which day this is and how it ended. */
function reportHeader(report: BranchDayReport, staff: StaffLookup): string[][] {
  const { closure, timezone } = report
  return [
    ['Branch', report.branchName],
    ['Day', formatDay(report.date)],
    ['Status', dayStatus(report)],
    ...(closure
      ? [
          [
            'Closed',
            `${formatMoment(closure.closedAt, timezone)} by ${staff(closure.closedBy)}`,
          ],
          ...(closure.counts.notes
            ? [['Closing notes', closure.counts.notes]]
            : []),
        ]
      : []),
    ['Printed', formatMoment(report.generatedAt, timezone)],
    ['Currency', 'BHD'],
  ]
}

export function branchDayCsv(
  report: BranchDayReport,
  staff: StaffLookup,
): string {
  return toCsv([
    ...reportHeader(report, staff),
    ...reportTables(report, staff).flatMap(({ title, headers, rows }) => [
      [],
      [title],
      headers,
      ...rows,
    ]),
  ])
}

export function downloadBranchDay(
  report: BranchDayReport,
  staff: StaffLookup,
): void {
  // The byte order mark makes Excel read Arabic names as UTF-8.
  const url = URL.createObjectURL(
    new Blob(['\uFEFF', branchDayCsv(report, staff)], {
      type: 'text/csv;charset=utf-8',
    }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = `branch-closing-${report.branchName}-${report.date}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const STYLES = `
  @page { size: A4; margin: 15mm }
  body { font: 12px system-ui, sans-serif; color: #1c1917 }
  h1 { font-size: 22px; margin: 0 0 8px }
  h2 { font-size: 14px; margin: 20px 0 6px; break-after: avoid }
  table { border-collapse: collapse; width: 100% }
  th, td { padding: 5px 6px; border-bottom: 1px solid #ddd; text-align: start; vertical-align: top }
  .number { text-align: end; font-variant-numeric: tabular-nums; white-space: nowrap }
  thead { display: table-header-group }
  tr { break-inside: avoid }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 3px 16px; margin: 0 }
  dt { color: #57534e }
  dd { margin: 0; white-space: pre-wrap }
  .signatures { display: flex; gap: 40px; margin-top: 48px; break-inside: avoid }
  .signatures p { flex: 1; border-top: 1px solid #1c1917; padding-top: 6px }`

export function branchDayHtml(
  report: BranchDayReport,
  staff: StaffLookup,
): string {
  const table = ({ title, headers, rows }: ReportTable) => {
    if (!rows.length)
      return `<h2>${escapeHtml(title)}</h2><p>None recorded.</p>`
    const attributes = headers.map((_, index) =>
      rows.some((row) => typeof row[index] === 'number')
        ? 'class="number"'
        : 'dir="auto"',
    )
    const head = headers
      .map(
        (header, index) =>
          `<th ${attributes[index]}>${escapeHtml(header)}</th>`,
      )
      .join('')
    const body = rows
      .map((row) => {
        const cells = row.map((value, index) => {
          const text =
            typeof value === 'number' ? formatBhd(value) : String(value ?? '')
          return `<td ${attributes[index]}>${escapeHtml(text)}</td>`
        })
        return `<tr>${cells.join('')}</tr>`
      })
      .join('')
    return `<h2 dir="auto">${escapeHtml(title)}</h2><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
  }
  const header = reportHeader(report, staff)
    .map(
      ([label, value]) =>
        `<dt>${escapeHtml(label)}</dt><dd dir="auto">${escapeHtml(value)}</dd>`,
    )
    .join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Branch closing ${escapeHtml(report.branchName)} ${report.date}</title><style>${STYLES}</style></head><body><h1>Branch closing</h1><dl>${header}</dl>${reportTables(report, staff).map(table).join('')}<div class="signatures"><p>Counted by</p><p>Checked by</p></div></body></html>`
}

export function printBranchDay(
  report: BranchDayReport,
  staff: StaffLookup,
): Promise<void> {
  return printHtmlDocument(branchDayHtml(report, staff), 'branch closing')
}
