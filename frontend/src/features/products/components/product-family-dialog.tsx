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
import { useSaveProductFamily } from '../hooks/use-product-families'
import {
  productFamilySchema,
  productFamilyValues,
} from '../lib/product-family-schema'
import type { ProductFamily } from '../types/product-family'

/**
 * Creates a product family (`family: 'new'`), or renames/reprices one.
 * Repricing moves every variant that follows the family; variants with their
 * own price keep it unless the edit also applies the family price to them.
 */
export function ProductFamilyDialog({
  family,
  onOpenChange,
  onSaved,
}: {
  // null keeps the dialog closed.
  family: ProductFamily | 'new' | null
  onOpenChange: (open: boolean) => void
  onSaved?: (family: ProductFamily) => void
}) {
  return (
    <Dialog
      open={family !== null}
      onOpenChange={(open) => !open && onOpenChange(false)}
    >
      <DialogContent className="sm:max-w-md">
        {family !== null && (
          <FamilyForm
            key={family === 'new' ? 'new' : family.id}
            family={family === 'new' ? null : family}
            onDone={(saved) => {
              if (saved) onSaved?.(saved)
              onOpenChange(false)
            }}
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
  family: ProductFamily | null
  onDone: (saved?: ProductFamily) => void
}) {
  const mutation = useSaveProductFamily()
  const form = useForm({
    defaultValues: productFamilyValues(family),
    validators: { onSubmit: productFamilySchema },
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
            : 'Could not save this family.',
      })
      let saved: ProductFamily
      try {
        saved = await pending
      } catch {
        return
      }
      onDone(saved)
    },
  })
  const followers = family ? family.variantCount - family.overrideCount : 0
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
          {family ? `Edit ${family.name}` : 'New Product Family'}
        </DialogTitle>
        <DialogDescription>
          {family
            ? `The price applies to the ${followers} variant${followers === 1 ? '' : 's'} following this family.`
            : 'Group the sizes or colours of one product under a shared price. Each size is then added as its own product, with its own SKU and stock.'}
        </DialogDescription>
      </DialogHeader>
      <TextField form={form} name="name" label="Name" />
      <NumberField form={form} name="unitPrice" label="Price" unit={CURRENCY} />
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
                Also apply to the {family.overrideCount} variant
                {family.overrideCount === 1 ? '' : 's'} with their own price
              </FieldLabel>
            </div>
          )}
        </form.Field>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          Save Family
        </Button>
      </DialogFooter>
    </form>
  )
}
