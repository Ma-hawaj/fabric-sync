import { useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { NumberField, TextField } from '@/components/form/fields'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { StaffName } from '@/features/users/components/staff-name'
import { CURRENCY } from '@/lib/currency'
import { useBranchDayAction } from '../hooks/use-branch-closing'
import {
  canWrite,
  formatBhd,
  formatDay,
  formatMoment,
  methodLabel,
} from '../lib/branch-day'
import {
  createEmptyExpenseForm,
  expenseSchema,
} from '../lib/branch-closing-schema'
import { submitDayAction } from '../lib/submit-day-action'
import type {
  BranchDayReport,
  BranchExpense,
  ExpenseMethod,
} from '../types/branch-closing'
import { ReasonDialog } from './reason-dialog'

const EXPENSE_METHODS: ExpenseMethod[] = ['cash', 'benefit', 'card']

export function ExpensesSection({ report }: { report: BranchDayReport }) {
  const [adding, setAdding] = useState(false)
  const [voiding, setVoiding] = useState<BranchExpense | null>(null)
  const writable = canWrite(report)
  return (
    <section
      aria-labelledby="expenses-heading"
      className="space-y-4 rounded-xl border bg-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="expenses-heading" className="text-lg font-semibold">
          Expenses
        </h2>
        {writable && (
          <Button variant="outline" onClick={() => setAdding(true)}>
            Add expense
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        Money the branch spent that day. Only cash expenses come out of the
        drawer.
      </p>
      {report.expenses.length === 0 ? (
        <p className="text-sm text-muted-foreground">No expenses recorded.</p>
      ) : (
        <Table aria-label="Expenses">
          <TableHeader>
            <TableRow>
              <TableHead>Reason</TableHead>
              <TableHead>Method</TableHead>
              <TableHead>Paid to</TableHead>
              <TableHead>Reference</TableHead>
              <TableHead>Recorded</TableHead>
              <TableHead className="text-end">Amount ({CURRENCY})</TableHead>
              {writable && (
                <TableHead className="w-0">
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.expenses.map((expense) => (
              <TableRow key={expense.id}>
                <TableCell className="whitespace-normal">
                  {expense.reason}
                  {expense.voidedAt && (
                    <p className="text-xs text-muted-foreground">
                      Voided by <StaffName userId={expense.voidedBy} />:{' '}
                      {expense.voidReason}
                    </p>
                  )}
                </TableCell>
                <TableCell>{methodLabel(expense.paymentType)}</TableCell>
                <TableCell>{expense.paidTo || '—'}</TableCell>
                <TableCell>{expense.reference || '—'}</TableCell>
                <TableCell>
                  {formatMoment(expense.recordedAt, report.timezone)}
                  <p className="text-xs text-muted-foreground">
                    <StaffName userId={expense.recordedBy} />
                  </p>
                </TableCell>
                <TableCell
                  className={`text-end tabular-nums ${expense.voidedAt ? 'text-muted-foreground line-through' : ''}`}
                >
                  {formatBhd(expense.amount)}
                </TableCell>
                {writable && (
                  <TableCell>
                    {!expense.voidedAt && (
                      <PermissionGuard
                        method="POST"
                        path="/branch-closing/expenses/:id/void"
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Void ${expense.reason}`}
                          onClick={() => setVoiding(expense)}
                        >
                          Void
                        </Button>
                      </PermissionGuard>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {adding && (
        <ExpenseDialog report={report} onClose={() => setAdding(false)} />
      )}
      {voiding && (
        <ReasonDialog
          title="Void Expense"
          description={`${voiding.reason}, ${CURRENCY} ${formatBhd(voiding.amount)}. It stays on the report, marked as voided.`}
          path={`/expenses/${voiding.id}/void`}
          confirm="Void expense"
          messages={{
            loading: 'Voiding expense...',
            success: 'Expense voided.',
          }}
          onClose={() => setVoiding(null)}
        />
      )}
    </section>
  )
}

function ExpenseDialog({
  report,
  onClose,
}: {
  report: BranchDayReport
  onClose: () => void
}) {
  // One expense per opened dialog, so a retry can't record it twice.
  const requestId = useRef(crypto.randomUUID())
  const mutation = useBranchDayAction()
  const form = useForm({
    defaultValues: createEmptyExpenseForm(),
    validators: { onSubmit: expenseSchema },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync({
        path: '/expenses',
        body: {
          ...value,
          requestId: requestId.current,
          branchId: report.branchId,
          date: report.date,
        },
      })
      const saved = await submitDayAction(pending, {
        loading: 'Recording expense...',
        success: 'Expense recorded.',
      })
      if (saved) onClose()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add Expense</DialogTitle>
          <DialogDescription>
            {report.branchName}, {formatDay(report.date)}. Record customer
            refunds and cash taken to the bank elsewhere, not here.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          <fieldset disabled={mutation.isPending} className="space-y-4">
            <NumberField
              form={form}
              name="amount"
              label={`Amount (${CURRENCY})`}
              min={0}
              step={0.001}
              format={{ maximumFractionDigits: 3 }}
            />
            <form.Field name="paymentType">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor={field.name}>Paid by</FieldLabel>
                  <SegmentedOptions
                    id={field.name}
                    ariaLabel="Paid by"
                    options={EXPENSE_METHODS.map(methodLabel)}
                    value={methodLabel(field.state.value)}
                    onChange={(label) =>
                      field.handleChange(
                        EXPENSE_METHODS.find(
                          (method) => methodLabel(method) === label,
                        ) ?? 'cash',
                      )
                    }
                    columns={3}
                  />
                </Field>
              )}
            </form.Field>
            <TextField form={form} name="reason" label="What was it for?" />
            <TextField form={form} name="paidTo" label="Paid to (optional)" />
            <TextField
              form={form}
              name="reference"
              label="Receipt or reference (optional)"
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Record expense</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  )
}
