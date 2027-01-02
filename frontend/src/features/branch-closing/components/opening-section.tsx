import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { NumberField, TextareaField } from '@/components/form/fields'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { StaffName } from '@/features/users/components/staff-name'
import { CURRENCY } from '@/lib/currency'
import { useBranchDayAction } from '../hooks/use-branch-closing'
import { canWrite, formatBhd, formatDay, formatMoment } from '../lib/branch-day'
import { openingSchema } from '../lib/branch-closing-schema'
import type { OpeningFormValues } from '../lib/branch-closing-schema'
import { submitDayAction } from '../lib/submit-day-action'
import type { BranchDayReport } from '../types/branch-closing'

export function OpeningSection({ report }: { report: BranchDayReport }) {
  const { opening, carriedCash } = report
  const [correcting, setCorrecting] = useState(false)
  const writable = canWrite(report)
  return (
    <section
      aria-labelledby="opening-heading"
      className="space-y-4 rounded-xl border bg-card p-5"
    >
      <h2 id="opening-heading" className="text-lg font-semibold">
        Opening cash
      </h2>
      {opening ? (
        <>
          <p className="text-2xl tabular-nums">
            {CURRENCY} {formatBhd(opening.amount)}
          </p>
          <p className="text-sm text-muted-foreground">
            {opening.supersedesId ? 'Corrected' : 'Recorded'}{' '}
            {formatMoment(opening.recordedAt, report.timezone)} by{' '}
            <StaffName userId={opening.recordedBy} />
          </p>
          {opening.notes && (
            <p className="text-sm whitespace-pre-wrap">{opening.notes}</p>
          )}
          {writable && !correcting && (
            <PermissionGuard
              method="POST"
              path="/branch-closing/openings/:id/corrections"
            >
              <Button variant="outline" onClick={() => setCorrecting(true)}>
                Correct opening cash
              </Button>
            </PermissionGuard>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {writable
            ? 'Count the cash in the drawer before the day starts.'
            : 'No opening cash was recorded.'}
        </p>
      )}
      {carriedCash && (
        <p className="text-sm text-muted-foreground">
          The closing on {formatDay(carriedCash.date)} left {CURRENCY}{' '}
          {formatBhd(carriedCash.amount)} in the drawer.
        </p>
      )}
      {writable && (!opening || correcting) && (
        <OpeningForm
          key={opening?.id ?? 'new'}
          report={report}
          onDone={() => setCorrecting(false)}
        />
      )}
    </section>
  )
}

function OpeningForm({
  report,
  onDone,
}: {
  report: BranchDayReport
  onDone: () => void
}) {
  const { opening } = report
  const mutation = useBranchDayAction()
  const defaultValues: OpeningFormValues = {
    amount: opening?.amount ?? '',
    notes: '',
  }
  const form = useForm({
    defaultValues,
    validators: {
      onSubmit: openingSchema(report.carriedCash, opening !== null),
    },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync(
        opening
          ? { path: `/openings/${opening.id}/corrections`, body: value }
          : {
              path: '/openings',
              body: {
                ...value,
                branchId: report.branchId,
                date: report.date,
              },
            },
      )
      const saved = await submitDayAction(pending, {
        loading: 'Saving opening cash...',
        success: opening ? 'Opening cash corrected.' : 'Opening cash saved.',
      })
      if (saved) onDone()
    },
  })
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <fieldset disabled={mutation.isPending} className="max-w-md space-y-4">
        <NumberField
          form={form}
          name="amount"
          label={`Cash counted (${CURRENCY})`}
          min={0}
          step={0.001}
          format={{ maximumFractionDigits: 3 }}
        />
        <TextareaField
          form={form}
          name="notes"
          label={opening ? 'Reason for the correction' : 'Notes (optional)'}
        />
        <div className="flex gap-2">
          <Button type="submit">
            {opening ? 'Save correction' : 'Save opening cash'}
          </Button>
          {opening && (
            <Button type="button" variant="outline" onClick={onDone}>
              Cancel
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  )
}
