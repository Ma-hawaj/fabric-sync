import { useForm } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  DateField,
  NumberField,
  PhoneField,
  TextField,
} from '@/components/form/fields'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { CURRENCY } from '@/lib/currency'
import { useCreateGiftCard } from './hooks/use-create-gift-card'
import { giftCardFormSchema } from './lib/gift-card-schema'
import { createEmptyGiftCardForm } from './types/gift-card-form'
import type { Customer } from '@/features/customers/types/customers'
import {
  CUSTOMER_SEARCH_FIELDS,
  CUSTOMER_SEARCH_PLACEHOLDER,
  customerOptionLabel,
} from '@/features/customers/lib/customer-picker'

/**
 * Issue a free (complimentary) gift card: standalone credit with no payment
 * and no invoice; the server records its issuer. Paid gift cards are sold on
 * the invoice form instead.
 */
export function GiftCardFormPage() {
  const navigate = useNavigate()
  const createGiftCard = useCreateGiftCard()

  const form = useForm({
    defaultValues: createEmptyGiftCardForm(),
    validators: { onSubmit: giftCardFormSchema },
    onSubmit: async ({ value }) => {
      const pending = createGiftCard.mutateAsync(value)

      toast.promise(pending, {
        loading: 'Issuing gift card...',
        success: (card) =>
          `${card.code} was issued for ${CURRENCY} ${card.initialAmount.toFixed(2)}.`,
        error: 'Could not issue this gift card. Please try again.',
      })

      try {
        await pending
      } catch {
        return
      }
      await navigate({ to: '/gift-cards' })
    },
  })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold leading-tight tracking-tight">
          Issue Free Gift Card
        </h1>
        <p className="text-muted-foreground">
          This is for free gift cards only: it issues complimentary credit with
          no payment and no invoice. VAT applies to the goods or services when
          this credit is used. To sell a paid gift card, use the invoice form.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          To replace a lost card, choose Replace card from the existing card’s
          actions.
        </p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="max-w-xl space-y-6"
      >
        <div className="space-y-4 rounded-xl border border-border/60 bg-card p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <NumberField
              form={form}
              name="amount"
              label="Amount"
              unit={CURRENCY}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            A unique code is generated automatically when you save.
          </p>
          <TextField
            form={form}
            name="boughtFor"
            label="Bought for (optional)"
          />
          <PhoneField
            form={form}
            name="recipientPhone"
            label="Recipient phone"
            defaultCountry="BH"
          />
          <p className="text-xs text-muted-foreground">
            Send the gift card to this number via WhatsApp after saving.
          </p>

          <form.Field name="customerId">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor={field.name}>
                  Bought by (optional)
                </FieldLabel>
                <AsyncCombobox<Customer>
                  id={field.name}
                  endpoint="/customers"
                  queryKey="gift-card-customers"
                  searchField={CUSTOMER_SEARCH_FIELDS}
                  placeholder={CUSTOMER_SEARCH_PLACEHOLDER}
                  emptyMessage="No customers found."
                  toOption={(customer) => ({
                    value: customer.id,
                    label: customerOptionLabel(customer),
                  })}
                  value={field.state.value || null}
                  onValueChange={(customerId) =>
                    field.handleChange(customerId ?? '')
                  }
                />
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>

          <DateField
            form={form}
            name="expiresOn"
            label="Expires On (optional)"
          />
          <p className="text-xs text-muted-foreground">
            Defaults to three months from today. Clear it for a card that never
            expires. A card is still redeemable on its expiry date itself.
          </p>
        </div>

        <form.Subscribe
          selector={(state) =>
            [state.submissionAttempts, state.isValid] as const
          }
        >
          {([submissionAttempts, isValid]) =>
            submissionAttempts > 0 &&
            !isValid && (
              <p className="text-sm font-medium text-destructive">
                Please fix the highlighted fields before saving.
              </p>
            )
          }
        </form.Subscribe>

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate({ to: '/gift-cards' })}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={createGiftCard.isPending}>
            Save
          </Button>
        </div>
      </form>
    </div>
  )
}
