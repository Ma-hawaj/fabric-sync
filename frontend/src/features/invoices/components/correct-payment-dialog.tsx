import { useForm } from '@tanstack/react-form'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Field, FieldError } from '@/components/ui/field'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { ORDER_RECEIVING_FILTERS } from '@/features/locations/lib/location-filters'
import type { Location } from '@/features/locations/types/location'
import { NumberField } from '@/components/form/fields'
import { CURRENCY } from '@/lib/currency'
import { ApiError } from '@/lib/api'
import {
  useCorrectPayment,
  useRemovePayment,
} from '../hooks/use-correct-payment'
import {
  correctPaymentSchema,
  createCorrectPaymentForm,
} from '../lib/correct-payment-schema'
import type { PaymentCorrectionMode } from '../lib/correct-payment-schema'
import type { PaymentType } from '../types/invoices'
import type { InvoicePayment } from '../types/invoice-detail'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

const paymentTypeOptions: { value: PaymentType; label: string }[] = [
  { value: 'benefit', label: 'Benefit' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'coupon', label: 'Coupon' },
]

function correctionFailure(error: unknown): string {
  if (error instanceof ApiError && [400, 403, 404].includes(error.status)) {
    return error.message
  }
  return 'Could not change the payment. Refresh the invoice and try again.'
}

export interface PaymentCorrectionTarget {
  payment: InvoicePayment
  mode: PaymentCorrectionMode
}

/**
 * A manager's edit or removal of one recorded payment. The reason is
 * required: it is kept in the invoice's history next to the old values.
 */
export function CorrectPaymentDialog({
  invoiceId,
  balanceDue,
  target,
  onClose,
}: {
  invoiceId: string
  balanceDue: number
  target: PaymentCorrectionTarget | null
  onClose: () => void
}) {
  return target ? (
    <CorrectPaymentSession
      key={`${target.mode}-${target.payment.id}`}
      invoiceId={invoiceId}
      balanceDue={balanceDue}
      target={target}
      onClose={onClose}
    />
  ) : null
}

function CorrectPaymentSession({
  invoiceId,
  balanceDue,
  target: { payment, mode },
  onClose,
}: {
  invoiceId: string
  balanceDue: number
  target: PaymentCorrectionTarget
  onClose: () => void
}) {
  const correct = useCorrectPayment()
  const remove = useRemovePayment()
  const pendingMutation = mode === 'edit' ? correct : remove
  const removing = mode === 'remove'

  const form = useForm({
    defaultValues: createCorrectPaymentForm(payment),
    validators: {
      onSubmit: correctPaymentSchema(
        mode,
        payment,
        payment.amount + Math.max(balanceDue, 0),
      ),
    },
    onSubmit: async ({ value }) => {
      const reason = value.reason.trim()
      const pending = removing
        ? remove.mutateAsync({ invoiceId, paymentId: payment.id, reason })
        : correct.mutateAsync({
            invoiceId,
            paymentId: payment.id,
            amount: value.amount as number,
            paymentType: value.paymentType || undefined,
            // Unchanged is left out: a since-retired branch can't be named.
            branchId:
              value.branchId && value.branchId !== payment.branchId
                ? value.branchId
                : undefined,
            reason,
          })
      toast.promise(pending, {
        loading: removing ? 'Removing payment...' : 'Correcting payment...',
        success: removing ? 'Payment removed.' : 'Payment corrected.',
        error: correctionFailure,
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
      onOpenChange={(open) => !open && !pendingMutation.isPending && onClose()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {removing ? 'Remove Payment' : 'Correct Payment'}
          </DialogTitle>
          <DialogDescription>
            {currencyFormatter.format(payment.amount)}
            {payment.paymentType ? ` ${payment.paymentType}` : ''}, taken{' '}
            {new Date(payment.paidAt).toLocaleString()}.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void form.handleSubmit()
          }}
        >
          <fieldset disabled={pendingMutation.isPending} className="space-y-4">
            {removing ? (
              <p className="text-sm text-muted-foreground">
                Removes this payment from the invoice, for a duplicate or a
                payment entered on the wrong invoice. The balance due goes up by
                its amount. The removal stays in the invoice history.
              </p>
            ) : (
              <>
                <NumberField
                  form={form}
                  name="amount"
                  label={`Amount (${CURRENCY})`}
                />
                <form.Field name="paymentType">
                  {(field: any) => (
                    <Field data-invalid={field.state.meta.errors.length > 0}>
                      <Label htmlFor={field.name}>Payment Method</Label>
                      <Select
                        items={paymentTypeOptions}
                        value={field.state.value}
                        onValueChange={(value) =>
                          field.handleChange(value ?? '')
                        }
                      >
                        <SelectTrigger id={field.name} className="w-full">
                          <SelectValue placeholder="Select payment method..." />
                        </SelectTrigger>
                        <SelectContent>
                          {paymentTypeOptions.map((option) => (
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
                <form.Field name="branchId">
                  {(field: any) => (
                    <Field>
                      <Label htmlFor={field.name}>Taken at</Label>
                      <AsyncCombobox<Location>
                        id={field.name}
                        endpoint="/locations"
                        queryKey="taken-at-branch"
                        searchField="name"
                        filters={ORDER_RECEIVING_FILTERS}
                        toOption={(location) => ({
                          value: location.id,
                          label: location.name,
                        })}
                        getValueLabel={(id) =>
                          id === payment.branchId
                            ? (payment.branchName ?? null)
                            : null
                        }
                        value={field.state.value || null}
                        onValueChange={(id) =>
                          field.handleChange(id ?? payment.branchId ?? '')
                        }
                        placeholder="Select a branch..."
                        emptyMessage="No active branches found."
                      />
                    </Field>
                  )}
                </form.Field>
              </>
            )}

            <form.Field name="reason">
              {(field: any) => (
                <Field data-invalid={field.state.meta.errors.length > 0}>
                  <Label htmlFor={field.name}>Reason</Label>
                  <Textarea
                    id={field.name}
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                    onBlur={field.handleBlur}
                    placeholder={
                      removing
                        ? 'e.g. Recorded twice'
                        : 'e.g. Entered 50 instead of 40'
                    }
                  />
                  <FieldError errors={field.state.meta.errors} />
                </Field>
              )}
            </form.Field>

            {pendingMutation.error && (
              <p role="alert" className="text-sm text-destructive">
                {correctionFailure(pendingMutation.error)}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={pendingMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant={removing ? 'destructive' : 'default'}
                disabled={pendingMutation.isPending}
              >
                {removing ? 'Remove Payment' : 'Save Correction'}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  )
}
