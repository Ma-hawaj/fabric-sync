import { PlusIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CURRENCY } from '@/lib/currency'
import type { SplitPayments } from '../hooks/use-split-payments'
import type { PaymentType } from '../types/invoices'

const paymentTypeOptions: { value: PaymentType; label: string }[] = [
  { value: 'benefit', label: 'Benefit' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'coupon', label: 'Coupon' },
]

interface SplitPaymentFieldsProps {
  idPrefix: string
  payments: SplitPayments
  disabled?: boolean
}

/** One amount and method per way the customer pays. Nothing owed, nothing shown. */
export function SplitPaymentFields({
  idPrefix,
  payments,
  disabled = false,
}: SplitPaymentFieldsProps) {
  const { rows, balance, remaining, invalidKeys } = payments
  if (balance <= 0) return null

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      {rows.map((row, index) => {
        const suffix = rows.length > 1 ? ` ${index + 1}` : ''
        const invalid = invalidKeys.includes(row.key)
        return (
          <div key={row.key} className="flex items-start gap-2">
            <Field data-invalid={invalid} className="min-w-0 flex-1">
              <Label htmlFor={`${idPrefix}-amount-${index}`}>
                Amount{suffix} ({CURRENCY})
              </Label>
              <Input
                id={`${idPrefix}-amount-${index}`}
                inputMode="decimal"
                placeholder="0.00"
                aria-invalid={invalid}
                value={row.amount}
                onChange={(e) => payments.setAmount(row.key, e.target.value)}
              />
              <FieldError
                errors={
                  invalid
                    ? [
                        {
                          message: 'Enter an amount with at most two decimals.',
                        },
                      ]
                    : []
                }
              />
            </Field>
            <Field className="min-w-0 flex-1">
              <Label htmlFor={`${idPrefix}-method-${index}`}>
                Method{suffix}
              </Label>
              <Select
                items={paymentTypeOptions}
                value={row.paymentType}
                disabled={disabled}
                onValueChange={(value) => {
                  if (value) payments.setMethod(row.key, value)
                }}
              >
                <SelectTrigger
                  id={`${idPrefix}-method-${index}`}
                  className="w-full"
                >
                  <SelectValue placeholder="Method..." />
                </SelectTrigger>
                <SelectContent>
                  {paymentTypeOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {rows.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="mt-5.5"
                aria-label={`Remove payment ${index + 1}`}
                onClick={() => payments.remove(row.key)}
              >
                <XIcon />
              </Button>
            )}
          </div>
        )
      })}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full"
        onClick={payments.add}
      >
        <PlusIcon />
        Add Payment Method
      </Button>
      {remaining < 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {CURRENCY} {(-remaining).toFixed(2)} more than the remaining balance.
        </p>
      ) : (
        remaining > 0 && (
          <p className="flex justify-between text-sm">
            <span className="text-muted-foreground">Still to pay</span>
            <span className="tabular-nums">
              {CURRENCY} {remaining.toFixed(2)}
            </span>
          </p>
        )
      )}
    </fieldset>
  )
}
