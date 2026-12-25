import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { NumberField, TextField, TextareaField } from '@/components/form/fields'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { StaffName } from '@/features/users/components/staff-name'
import { CURRENCY } from '@/lib/currency'
import { useBranchDayAction } from '../hooks/use-branch-closing'
import {
  canWrite,
  compareCounts,
  formatBhd,
  formatMoment,
  isLate,
} from '../lib/branch-day'
import {
  completeCounts,
  countsSchema,
  createEmptyCountsForm,
} from '../lib/branch-closing-schema'
import { submitDayAction } from '../lib/submit-day-action'
import type { BranchDayReport, DayClosure } from '../types/branch-closing'
import { ComparisonTable } from './comparison-table'
import { ReasonDialog } from './reason-dialog'

export function ClosingSection({
  report,
  stale,
}: {
  report: BranchDayReport
  /** The figures on screen couldn't be refreshed. */
  stale: boolean
}) {
  const [reopening, setReopening] = useState(false)
  const { closure } = report
  return (
    <section
      aria-labelledby="closing-heading"
      className="space-y-4 rounded-xl border bg-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="closing-heading" className="text-lg font-semibold">
          {closure ? 'Closing count' : 'Count and close'}
        </h2>
        {closure && (
          <PermissionGuard
            method="POST"
            path="/branch-closing/closures/:id/reopen"
          >
            <Button variant="outline" onClick={() => setReopening(true)}>
              Reopen day
            </Button>
          </PermissionGuard>
        )}
      </div>
      {closure ? (
        <SavedClosing closure={closure} timezone={report.timezone} />
      ) : !canWrite(report) ? (
        <p className="text-sm text-muted-foreground">
          This day hasn&rsquo;t started yet.
        </p>
      ) : report.opening ? (
        <CountsForm report={report} stale={stale} />
      ) : (
        <p className="text-sm text-muted-foreground">
          Save the opening cash first.
        </p>
      )}
      {reopening && closure && (
        <ReasonDialog
          title="Reopen Day"
          description="Staff can change this day again and must count and close it once more. This closing stays on the report."
          path={`/closures/${closure.id}/reopen`}
          confirm="Reopen day"
          messages={{ loading: 'Reopening day...', success: 'Day reopened.' }}
          onClose={() => setReopening(false)}
        />
      )}
    </section>
  )
}

/** One saved count: the current closing, or an earlier one since reopened. */
export function SavedClosing({
  closure,
  timezone,
}: {
  closure: DayClosure
  timezone: string
}) {
  const { counts } = closure
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Closed {closure.late ? 'late, ' : ''}
        {formatMoment(closure.closedAt, timezone)} by{' '}
        <StaffName userId={closure.closedBy} />
      </p>
      <ComparisonTable comparison={closure.comparison} label="Closing count" />
      {counts.cashAdded > 0 && (
        <p className="text-sm">
          Cash added: {CURRENCY} {formatBhd(counts.cashAdded)}
        </p>
      )}
      {counts.cashRemoved > 0 && (
        <p className="text-sm">
          Cash taken out: {CURRENCY} {formatBhd(counts.cashRemoved)}
          {counts.removalReference && ` (${counts.removalReference})`}
        </p>
      )}
      {counts.notes && (
        <p className="text-sm whitespace-pre-wrap">{counts.notes}</p>
      )}
      {closure.reopenedAt && (
        <p className="text-sm">
          Reopened {formatMoment(closure.reopenedAt, timezone)} by{' '}
          <StaffName userId={closure.reopenedBy} />: {closure.reopenReason}
        </p>
      )}
    </div>
  )
}

function CountsForm({
  report,
  stale,
}: {
  report: BranchDayReport
  stale: boolean
}) {
  const mutation = useBranchDayAction()
  const form = useForm({
    defaultValues: createEmptyCountsForm(),
    validators: { onSubmit: countsSchema(report) },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync({
        path: '/closures',
        body: {
          branchId: report.branchId,
          date: report.date,
          fingerprint: report.fingerprint,
          counts: value,
        },
      })
      await submitDayAction(pending, {
        loading: 'Closing the day...',
        success: 'Day closed.',
      })
    },
  })
  const amountField = (name: string, label: string, signed = false) => (
    <NumberField
      form={form}
      name={name}
      label={`${label} (${CURRENCY})`}
      min={signed ? undefined : 0}
      step={0.001}
      format={{ maximumFractionDigits: 3 }}
    />
  )
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <fieldset disabled={mutation.isPending || stale} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-3">
          {amountField('cashAdded', 'Cash added')}
          {amountField('cashRemoved', 'Cash taken out')}
          <TextField
            form={form}
            name="removalReference"
            label="Deposit reference (optional)"
          />
        </div>
        <p className="text-sm text-muted-foreground">
          Cash added is change brought in. Cash taken out went to the bank or
          another branch. Don&rsquo;t include expenses or customer refunds;
          they&rsquo;re already counted.
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          {amountField('actualCash', 'Cash left in the drawer')}
          {amountField('actualBenefit', 'Benefit total', true)}
          {amountField('actualCard', 'Card total', true)}
        </div>
        <p className="text-sm text-muted-foreground">
          Enter the Benefit and card totals after refunds, from the terminal or
          bank app.
        </p>
        <form.Subscribe selector={(state) => state.values}>
          {(values) => {
            const counts = completeCounts(values)
            return counts ? (
              <ComparisonTable
                comparison={compareCounts(report, counts)}
                label="Expected against counted"
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Enter every total to compare it with what was recorded.
              </p>
            )
          }}
        </form.Subscribe>
        <TextareaField
          form={form}
          name="notes"
          label={
            isLate(report)
              ? 'Why is this day being closed late?'
              : 'Closing notes'
          }
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit">Close day</Button>
          <p className="text-sm text-muted-foreground">
            {isLate(report)
              ? 'Saves this count and locks the day.'
              : 'Saves this count. No more sales, payments or refunds can be recorded here today.'}
          </p>
        </div>
      </fieldset>
    </form>
  )
}
