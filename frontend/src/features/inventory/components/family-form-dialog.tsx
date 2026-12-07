import { useForm } from '@tanstack/react-form'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FieldLabel } from '@/components/ui/field'
import { NumberField, TextField } from '@/components/form/fields'
import { ApiError } from '@/lib/api'
import { CURRENCY } from '@/lib/currency'
import { useSaveMaterialFamily } from '../hooks/use-material-families'
import {
  materialFamilySchema,
  materialFamilyValues,
} from '../lib/material-family-schema'
import type { MaterialFamily } from '../types/material-family'

/**
 * Creates a fabric family, or renames/reprices one. Repricing reprices every
 * colour that follows the family; colours with their own price keep it unless
 * the edit also asks to apply the family price to them.
 */
export function FamilyFormDialog({
  family,
  onOpenChange,
}: {
  // 'new' creates; a family edits it; null keeps the dialog closed.
  family: MaterialFamily | 'new' | null
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog
      open={family !== null}
      onOpenChange={(open) => !open && onOpenChange(false)}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {family !== null && (
          <FamilyForm
            key={family === 'new' ? 'new' : family.id}
            family={family === 'new' ? null : family}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function FamilyForm({
  family,
  onDone,
}: {
  family: MaterialFamily | null
  onDone: () => void
}) {
  const mutation = useSaveMaterialFamily()
  const form = useForm({
    defaultValues: materialFamilyValues(family),
    validators: { onSubmit: materialFamilySchema },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync({
        familyId: family?.id,
        values: value,
      })
      toast.promise(pending, {
        loading: 'Saving family...',
        success: (saved) => `${saved.name} saved.`,
        error: (error) =>
          error instanceof ApiError && error.status === 409
            ? 'A family with this name already exists.'
            : error instanceof ApiError
              ? error.message
              : 'Could not save this family.',
      })
      try {
        await pending
      } catch {
        return
      }
      onDone()
    },
  })
  const followers = family ? family.colourCount - family.overrideCount : 0
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {family ? `Edit ${family.name}` : 'New Family'}
        </DialogTitle>
        <DialogDescription>
          {family
            ? `The price applies to the ${followers} colour${followers === 1 ? '' : 's'} following this family.`
            : 'Name the fabric and set the price its colours will share.'}
        </DialogDescription>
      </DialogHeader>
      <TextField form={form} name="name" label="Name" />
      <div className="space-y-3">
        <p className="text-sm font-medium">
          Garment prices incl. VAT ({CURRENCY})
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <NumberField form={form} name="juniorPrice" label="Junior price" />
          <NumberField form={form} name="normalPrice" label="Normal price" />
          <NumberField form={form} name="largePrice" label="Large price" />
        </div>
      </div>
      {family && family.overrideCount > 0 && (
        <form.Field name="resetOverrides">
          {(field) => (
            <div className="flex items-center gap-2">
              <Checkbox
                id={field.name}
                checked={field.state.value}
                onCheckedChange={(checked) =>
                  field.handleChange(checked === true)
                }
              />
              <FieldLabel htmlFor={field.name}>
                Also apply to the {family.overrideCount} colour
                {family.overrideCount === 1 ? '' : 's'} with their own price
              </FieldLabel>
            </div>
          )}
        </form.Field>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          Save Family
        </Button>
      </DialogFooter>
    </form>
  )
}
