import { useForm, useStore } from '@tanstack/react-form'
import { useEffect } from 'react'
import { PhoneField } from '@/components/form/fields'
import { Button } from '@/components/ui/button'
import { otherNumberSchema } from './lib/other-number-schema'

interface Props {
  disabled: boolean
  /** Resolves to false when the number was refused, so it stays to be fixed. */
  onAdd: (mobile: string) => Promise<boolean>
  /** Whether a number is typed in but not on the recipient list yet. */
  onPendingChange: (pending: boolean) => void
}

export function OtherNumberForm({ disabled, onAdd, onPendingChange }: Props) {
  const form = useForm({
    defaultValues: { mobile: '' },
    validators: { onSubmit: otherNumberSchema },
    onSubmit: async ({ value }) => {
      if (await onAdd(value.mobile)) form.reset()
    },
  })
  const pending = useStore(form.store, (state) => state.values.mobile !== '')
  useEffect(() => onPendingChange(pending), [pending, onPendingChange])
  return (
    <form
      className="space-y-2 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        // The dialog can be mounted inside another form (the invoice form).
        event.stopPropagation()
        void form.handleSubmit()
      }}
    >
      <fieldset disabled={disabled} className="space-y-2">
        <PhoneField
          form={form}
          name="mobile"
          label="Send to another number"
          defaultCountry="BH"
        />
        <Button type="submit" variant="outline" size="sm" disabled={disabled}>
          Add number
        </Button>
      </fieldset>
      <p className="text-xs text-muted-foreground">
        {pending
          ? 'Add this number to the recipients, or clear it, before sending.'
          : 'Used for this message only. The customer’s saved number does not change. Untick the customer above to send only to the other number.'}
      </p>
    </form>
  )
}
