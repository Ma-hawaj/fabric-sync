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
import type { PaymentType } from '../types/orders'

const paymentTypeOptions: { value: PaymentType; label: string }[] = [
  { value: 'benefit', label: 'Benefit' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'coupon', label: 'Coupon' },
]

/** What the customer pays now, and how. A method is only asked for once an amount is entered. */
export function parsePaidAmount(amount: string) {
  const parsed = amount === '' ? 0 : Number(amount)
  return {
    parsed,
    // At most two decimals: the ledger keeps cents, so a finer amount would be
    // checked at one value and stored at another.
    valid:
      amount === '' ||
      (!Number.isNaN(parsed) &&
        parsed >= 0 &&
        Math.abs(parsed * 100 - Math.round(parsed * 100)) < 1e-6),
    needsMethod: parsed > 0,
  }
}

interface RepairPaymentFieldsProps {
  idPrefix: string
  label: string
  amount: string
  onAmountChange: (value: string) => void
  paymentType: PaymentType | ''
  onPaymentTypeChange: (value: PaymentType) => void
}

export function RepairPaymentFields({
  idPrefix,
  label,
  amount,
  onAmountChange,
  paymentType,
  onPaymentTypeChange,
}: RepairPaymentFieldsProps) {
  const { valid, needsMethod } = parsePaidAmount(amount)

  return (
    <>
      <Field data-invalid={!valid}>
        <Label htmlFor={`${idPrefix}-amount`}>
          {label} ({CURRENCY})
        </Label>
        <Input
          id={`${idPrefix}-amount`}
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          onChange={(e) => onAmountChange(e.target.value)}
        />
        <FieldError
          errors={
            !valid
              ? [{ message: 'Enter an amount with at most two decimals.' }]
              : []
          }
        />
      </Field>

      {needsMethod && (
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-payment-type`}>Payment Method</Label>
          <Select
            items={paymentTypeOptions}
            value={paymentType}
            onValueChange={(value: PaymentType) => onPaymentTypeChange(value)}
          >
            <SelectTrigger id={`${idPrefix}-payment-type`} className="w-full">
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
        </div>
      )}
    </>
  )
}
