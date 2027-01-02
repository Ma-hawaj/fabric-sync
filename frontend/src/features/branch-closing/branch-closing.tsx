import { parseAsString, useQueryStates } from 'nuqs'
import { Link } from '@tanstack/react-router'
import { DownloadIcon, PrinterIcon, RefreshCwIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DatePicker } from '@/components/form/date-picker'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import { closingLocations } from '@/features/locations/lib/location-filters'
import { useUsers } from '@/features/users/hooks/use-users'
import { CURRENCY } from '@/lib/currency'
import { ClosingSection, SavedClosing } from './components/closing-section'
import { ComparisonTable } from './components/comparison-table'
import { ExpensesSection } from './components/expenses-section'
import { OpeningSection } from './components/opening-section'
import { RequireOpeningSetting } from './components/require-opening-setting'
import { useBranchDay } from './hooks/use-branch-closing'
import {
  activityLabel,
  activityMethod,
  dayStatus,
  describeChange,
  formatBhd,
  formatDay,
  formatTime,
  invoiceLabel,
  isReportDate,
  methodLabel,
  summaryRows,
} from './lib/branch-day'
import { downloadBranchDay, printBranchDay } from './lib/export-branch-day'
import type { BranchDayReport, ClosingActivity } from './types/branch-closing'

/** One branch's day: opening cash, expenses, the closing count and its report. */
export function BranchClosingPage() {
  const [url, setUrl] = useQueryStates({
    branchId: parseAsString.withDefault(''),
    date: parseAsString.withDefault(''),
  })
  const locations = useAllLocations()
  const preferred = useApplicableDefaultLocation('receiving')
  const branches = closingLocations(locations.data).map((branch) => ({
    value: branch.id,
    label: branch.isActive ? branch.name : `${branch.name} (inactive)`,
  }))
  const branchId = url.branchId || preferred?.id || ''
  const date = isReportDate(url.date) ? url.date : ''
  const {
    data: report,
    isError,
    isFetching,
    refetch,
  } = useBranchDay(branchId, date)

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Branch Closing
        </h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Count the drawer at the start and end of the day, and check it against
          what was recorded.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <label htmlFor="closing-branch" className="block text-sm font-medium">
            Branch
          </label>
          <Select
            items={branches}
            value={branchId || null}
            onValueChange={(value: string | null) =>
              void setUrl({ branchId: value ?? '' })
            }
          >
            <SelectTrigger id="closing-branch" className="min-w-52">
              <SelectValue placeholder="Choose a branch..." />
            </SelectTrigger>
            <SelectContent>
              {branches.map((branch) => (
                <SelectItem key={branch.value} value={branch.value}>
                  {branch.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="closing-date" className="block text-sm font-medium">
            Day
          </label>
          <DatePicker
            id="closing-date"
            label="day"
            className="w-56"
            value={date}
            placeholder="Today"
            onValueChange={(value) => void setUrl({ date: value })}
          />
        </div>
        <Button
          variant="outline"
          disabled={!branchId || isFetching}
          onClick={() => void refetch()}
        >
          <RefreshCwIcon className={isFetching ? 'animate-spin' : ''} />
          Refresh
        </Button>
      </div>
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          {report
            ? 'Could not refresh this day. What you typed is kept. Refresh again before closing.'
            : 'Could not load this day. Refresh to try again.'}
        </p>
      )}
      {locations.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load the branches. Reload the page to try again.
        </p>
      )}
      {!branchId ? (
        <p className="text-sm text-muted-foreground">
          Choose the branch to open or close.
        </p>
      ) : !report ? (
        !isError && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading...
          </p>
        )
      ) : (
        <BranchDay
          // Typed counts belong to one branch's day.
          key={`${report.branchId}:${report.date}`}
          report={report}
          stale={isError}
          onPickDate={(value) => void setUrl({ date: value })}
        />
      )}
    </div>
  )
}

function BranchDay({
  report,
  stale,
  onPickDate,
}: {
  report: BranchDayReport
  stale: boolean
  onPickDate: (date: string) => void
}) {
  const { data: users } = useUsers()
  const staffName = (id: string | null) =>
    users?.find((user) => user.id === id)?.name || id || 'Staff not recorded'

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">
            {report.branchName}, {formatDay(report.date)}
          </h2>
          <p className="text-sm text-muted-foreground">{dayStatus(report)}</p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => downloadBranchDay(report, staffName)}
          >
            <DownloadIcon />
            Export CSV
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              toast.promise(printBranchDay(report, staffName), {
                loading: 'Preparing the report...',
                success: 'Report ready to print.',
                error: 'Could not print the report.',
              })
            }
          >
            <PrinterIcon />
            Print
          </Button>
        </div>
      </div>

      {report.unclosedDates.length > 0 && (
        <div className="space-y-2 rounded-xl border p-4 text-sm">
          <p className="font-medium">Earlier days not closed yet</p>
          <div className="flex flex-wrap gap-2">
            {report.unclosedDates.map((date) => (
              <Button
                key={date}
                variant="outline"
                size="sm"
                onClick={() => onPickDate(date)}
              >
                {formatDay(date)}
              </Button>
            ))}
          </div>
        </div>
      )}

      {report.summary.unknownMethodCount > 0 && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/40 p-4 text-sm"
        >
          {report.summary.unknownMethodCount === 1
            ? '1 payment has no recorded method'
            : `${report.summary.unknownMethodCount} payments have no recorded method`}
          , so the count can&rsquo;t match. A manager can correct it on the
          invoice.
        </p>
      )}

      {report.laterChanges.length > 0 && <LaterChanges report={report} />}

      <OpeningSection report={report} />
      <ExpensesSection report={report} />
      <ClosingSection report={report} stale={stale} />

      {report.reopened.length > 0 && (
        <section
          aria-labelledby="reopened-heading"
          className="space-y-4 rounded-xl border bg-card p-5"
        >
          <h2 id="reopened-heading" className="text-lg font-semibold">
            Earlier closings of this day
          </h2>
          {report.reopened.map((closure) => (
            <SavedClosing
              key={closure.id}
              closure={closure}
              timezone={report.timezone}
            />
          ))}
        </section>
      )}

      <Takings report={report} />
      <Activity report={report} />
      <RequireOpeningSetting branchId={report.branchId} />
    </div>
  )
}

function InvoiceLink({ event }: { event: ClosingActivity }) {
  return (
    <Link
      to="/invoices/$invoiceId"
      params={{ invoiceId: event.invoiceId }}
      className="text-info hover:underline"
    >
      {invoiceLabel(event)}
    </Link>
  )
}

function LaterChanges({ report }: { report: BranchDayReport }) {
  return (
    <section
      aria-labelledby="changes-heading"
      className="space-y-4 rounded-xl border border-destructive/40 bg-card p-5"
    >
      <div>
        <h2 id="changes-heading" className="text-lg font-semibold">
          Changed after closing
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The rest of this report shows the day as it was closed.
        </p>
      </div>
      <ul className="space-y-1 text-sm">
        {report.laterChanges.map((change) => {
          const event = change.after ?? change.before
          return (
            event && (
              <li key={`${event.kind}-${event.id}`}>
                <InvoiceLink event={event} /> {activityLabel(event)}:{' '}
                {describeChange(change)}
              </li>
            )
          )
        })}
      </ul>
      {report.revisedComparison && (
        <ComparisonTable
          comparison={report.revisedComparison}
          label="Closing count against the changed records"
        />
      )}
    </section>
  )
}

function Takings({ report }: { report: BranchDayReport }) {
  return (
    <section
      aria-labelledby="takings-heading"
      className="space-y-4 rounded-xl border bg-card p-5"
    >
      <h2 id="takings-heading" className="text-lg font-semibold">
        Takings and sales
      </h2>
      <div className="grid gap-6 lg:grid-cols-2">
        <Table aria-label="Takings by method">
          <TableHeader>
            <TableRow>
              <TableHead>Method</TableHead>
              <TableHead className="text-end">Sales</TableHead>
              <TableHead className="text-end">Repairs</TableHead>
              <TableHead className="text-end">Refunds</TableHead>
              <TableHead className="text-end">Net ({CURRENCY})</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.tenders.map((tender) => (
              <TableRow key={tender.method}>
                <TableCell>{methodLabel(tender.method)}</TableCell>
                {[
                  tender.invoicePayments,
                  tender.repairPayments,
                  tender.refunds,
                  tender.net,
                ].map((value, index) => (
                  <TableCell key={index} className="text-end tabular-nums">
                    {formatBhd(value)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <dl className="space-y-2 text-sm">
          {summaryRows(report).map(({ label, value, count }) => (
            <div key={label} className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="tabular-nums">
                {count ? value : formatBhd(value)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="text-sm text-muted-foreground">
        Payments and refunds count at the branch that handled them. Sales count
        at the branch that issued the invoice.
      </p>
    </section>
  )
}

function Activity({ report }: { report: BranchDayReport }) {
  return (
    <section
      aria-labelledby="activity-heading"
      className="space-y-4 rounded-xl border bg-card p-5"
    >
      <h2 id="activity-heading" className="text-lg font-semibold">
        Activity
      </h2>
      {report.activity.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing recorded for this day.
        </p>
      ) : (
        <div className="max-h-[28rem] overflow-y-auto">
          <Table aria-label="Activity">
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Activity</TableHead>
                <TableHead>Invoice</TableHead>
                <TableHead>Method</TableHead>
                <TableHead className="text-end">Amount ({CURRENCY})</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.activity.map((event) => (
                <TableRow key={`${event.kind}-${event.id}`}>
                  <TableCell>
                    {formatTime(event.occurredAt, report.timezone)}
                  </TableCell>
                  <TableCell>{activityLabel(event)}</TableCell>
                  <TableCell>
                    <InvoiceLink event={event} />
                  </TableCell>
                  <TableCell>{activityMethod(event)}</TableCell>
                  <TableCell className="text-end tabular-nums">
                    {formatBhd(event.amount)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
