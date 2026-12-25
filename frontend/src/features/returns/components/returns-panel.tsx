import { PermissionGuard } from '@/components/permission-guard'
import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { NumberField, TextField } from '@/components/form/fields'
import { CURRENCY } from '@/lib/currency'
import { StaffName } from '@/features/users/components/staff-name'
import { money, failureMessage } from '../lib/display'
import { ReturnDialog } from './return-dialog'
import { useCreateRefund, useReturns } from '../hooks/use-returns'
import {
  createRefundForm,
  refundLimit,
  refundSchema,
} from '../lib/return-schema'
import type { CreateRefundInput, ReturnContext } from '../types/returns'

/**
 * The invoice's returns and cancellations, plus the dialog that records one.
 * Takes no space until there is something to show; the page's menu opens the
 * dialog.
 */
export function ReturnsPanel({
  invoiceId,
  dialogOpen,
  onDialogClose,
}: {
  invoiceId: string
  dialogOpen: boolean
  onDialogClose: () => void
}) {
  const { data, isError, refetch } = useReturns(invoiceId)
  if (!isError && !data) return null

  return (
    <>
      {data && dialogOpen && (
        <ReturnDialog
          invoiceId={invoiceId}
          context={data}
          onClose={onDialogClose}
        />
      )}
      {(isError || data.returns.length > 0) && (
        <section
          className="space-y-3 rounded-xl border bg-card px-5 py-4 shadow-sm"
          aria-labelledby="returns-heading"
        >
          <h2 id="returns-heading" className="text-base font-semibold">
            Returns & Cancellations
          </h2>
          {isError && (
            <div className="text-sm text-destructive" role="alert">
              Could not load returns.{' '}
              <Button variant="outline" onClick={() => void refetch()}>
                Retry
              </Button>
            </div>
          )}
          {data?.returns.map((entry) => {
            const firstRefund = data.refunds.find(
              (refund) => refund.adjustmentId === entry.id,
            )
            return (
              <article key={entry.id} className="rounded-lg border p-4 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong>
                    {entry.kind === 'cancellation' ? 'Cancellation' : 'Return'}{' '}
                    · {money(entry.amount)}
                  </strong>
                  <time dateTime={entry.createdAt}>
                    {new Date(entry.createdAt).toLocaleString()}
                  </time>
                </div>
                <p className="mt-1">{entry.reason}</p>
                {firstRefund && (
                  <a
                    href={`#refund-${firstRefund.id}`}
                    className="mt-1 inline-block text-xs text-info hover:underline"
                  >
                    View refund payments
                  </a>
                )}
                <ul className="mt-2 space-y-1 text-muted-foreground">
                  {entry.lines.map((line, index) => (
                    <li key={index}>
                      {line.description} × {line.quantity} ·{' '}
                      {money(line.amount)}
                      {line.restocked && (
                        <>
                          {' '}
                          · Restocked at{' '}
                          {line.restockLocationName ?? 'Location unavailable'}
                          {line.originalLocationName && (
                            <> (sold from {line.originalLocationName})</>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">
                  Recorded by <StaffName userId={entry.createdBy} />
                </p>
              </article>
            )
          })}
        </section>
      )}
    </>
  )
}

export function RefundPendingCreditAction({
  invoiceId,
  context,
}: {
  invoiceId: string
  context: ReturnContext | undefined
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <PermissionGuard method="POST" path="/invoices/:id/refunds">
        <Button
          variant="outline"
          disabled={!context || context.settlement.refundDue <= 0}
          onClick={() => setOpen(true)}
        >
          Refund Pending Credit
        </Button>
      </PermissionGuard>
      {open && context && (
        <RefundDialog
          invoiceId={invoiceId}
          context={context}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function RefundDialog({
  invoiceId,
  context: liveContext,
  onClose,
}: {
  invoiceId: string
  context: ReturnContext
  onClose: () => void
}) {
  const [context] = useState(liveContext)
  const mutation = useCreateRefund(invoiceId)
  const options = [
    ...(['cash', 'benefit', 'card'] as const)
      .filter(() => context.settlement.netAmountPaid > 0)
      .map((value) => ({
        value,
        label:
          value === 'benefit' ? 'Benefit' : value === 'cash' ? 'Cash' : 'Card',
      })),
    ...context.giftCards
      .filter((card) => card.refundableAmount > 0)
      .map((card) => ({
        value: `gift_card:${card.id}`,
        label: `Gift card ${card.code}`,
      })),
  ]
  const form = useForm({
    defaultValues: createRefundForm(),
    validators: { onSubmit: refundSchema(context) },
    onSubmit: async ({ value }) => {
      if (value.amount === '') return
      const gift = value.destination.startsWith('gift_card:')
      const pending = mutation.mutateAsync({
        reason: value.reason.trim(),
        amount: value.amount,
        paymentType: gift
          ? 'gift_card'
          : (value.destination as CreateRefundInput['paymentType']),
        giftCardId: gift ? value.destination.slice(10) : null,
      })
      toast.promise(pending, {
        loading: 'Recording refund...',
        success: 'Refund recorded.',
        error: failureMessage,
      })
      try {
        await pending
      } catch {
        return
      }
      onClose()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record Refund</DialogTitle>
          <DialogDescription>
            Customer credit available: {money(context.settlement.refundDue)}.
            Cash, Benefit and card refunds record money you have paid back. A
            gift card refund restores its balance immediately.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            void form.handleSubmit()
          }}
        >
          <form.Field name="destination">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="refund-destination">
                  Refund method
                </FieldLabel>
                <Select
                  items={options}
                  value={field.state.value}
                  disabled={mutation.isPending}
                  onValueChange={(value: string | null) =>
                    field.handleChange(value ?? '')
                  }
                >
                  <SelectTrigger id="refund-destination" className="w-full">
                    <SelectValue placeholder="Select refund method..." />
                  </SelectTrigger>
                  <SelectContent>
                    {options.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>
          <form.Subscribe selector={(state) => state.values.destination}>
            {(destination) => (
              <p className="text-sm text-muted-foreground">
                Maximum for this method:{' '}
                {money(refundLimit(context, destination))}
              </p>
            )}
          </form.Subscribe>
          <NumberField
            form={form}
            name="amount"
            label={`Refund amount (${CURRENCY})`}
          />
          <TextField form={form} name="reason" label="Reason for refund" />
          {mutation.isError && (
            <p role="alert" className="text-sm text-destructive">
              {failureMessage(mutation.error)}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              Confirm Refund
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
