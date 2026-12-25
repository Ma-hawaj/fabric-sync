import { useForm } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { PlusIcon, XIcon } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { NumberField, TextField } from '@/components/form/fields'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { ApiError } from '@/lib/api'
import { CURRENCY } from '@/lib/currency'
import { STOCK_FILTERS } from '@/features/locations/lib/location-filters'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import type { Location } from '@/features/locations/types/location'
import { useCreateProductFamilyWithSizes } from '../hooks/use-product-families'
import {
  createEmptyNewProductFamilyForm,
  createEmptySize,
  newProductFamilySchema,
  sizeName,
} from '../lib/new-product-family-schema'

const FAMILY = 'Family with Sizes'
const SINGLE = 'Single Product'

/**
 * Adds products, the way the inventory's New Material does: a whole family
 * with its sizes in one save (the price is entered once and every size
 * follows it), or a single product through the full product form.
 */
export function NewProductDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [kind, setKind] = useState(FAMILY)
  const navigate = useNavigate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New Product</DialogTitle>
          <DialogDescription>
            {kind === FAMILY
              ? 'Create a product and its sizes together. Every size has its own SKU and stock, and sells at the family price.'
              : 'Register one product that comes in a single size.'}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <div className="space-y-4">
            <SegmentedOptions
              ariaLabel="What to create"
              options={[FAMILY, SINGLE]}
              value={kind}
              onChange={setKind}
            />
            {kind === FAMILY ? (
              <NewFamilyForm onClose={() => onOpenChange(false)} />
            ) : (
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    onOpenChange(false)
                    void navigate({ to: '/products/new' })
                  }}
                >
                  Continue to Product Form
                </Button>
              </DialogFooter>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function NewFamilyForm({ onClose }: { onClose: () => void }) {
  const mutation = useCreateProductFamilyWithSizes()
  const form = useForm({
    defaultValues: createEmptyNewProductFamilyForm(),
    validators: { onSubmit: newProductFamilySchema },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync(value)
      toast.promise(pending, {
        loading: 'Creating family...',
        success: (family) =>
          `${family.name} created with ${family.variantCount} size${family.variantCount === 1 ? '' : 's'}.`,
        error: (error) =>
          error instanceof ApiError && error.status === 409
            ? 'A family or SKU with this name already exists.'
            : 'Could not create this family.',
      })
      try {
        await pending
      } catch {
        return
      }
      onClose()
    },
  })

  // Opening stock goes to the default stock location unless staff pick
  // another; a choice already made is never overwritten.
  const stockDefault = useApplicableDefaultLocation('stock')
  useEffect(() => {
    if (stockDefault && form.state.values.locationId === '')
      form.setFieldValue('locationId', stockDefault.id)
  }, [stockDefault, form])

  // Size rows still named after the family follow it as it is typed:
  // "S" becomes "Shemagh S", and stays in step until typed over.
  const syncSizeNames = (previous: string, next: string) => {
    form.state.values.sizes.forEach((size, index) => {
      const prefix = previous.trim() ? `${previous.trim()} ` : ''
      if (prefix && !size.name.startsWith(prefix)) return
      const bare = size.name.slice(prefix.length)
      if (!bare) return
      form.setFieldValue(
        `sizes[${index}].name` as never,
        sizeName(next, bare) as never,
      )
    })
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <form.Field name="name">
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor={field.name}>Family name</FieldLabel>
              <Input
                id={field.name}
                value={field.state.value}
                placeholder="e.g. Kashmiri Shemagh"
                aria-invalid={field.state.meta.errors.length > 0}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  syncSizeNames(field.state.value, event.target.value)
                  field.handleChange(event.target.value)
                }}
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>
        <NumberField
          form={form}
          name="unitPrice"
          label="Price incl. VAT"
          unit={CURRENCY}
        />
      </div>

      <form.Field name="locationId">
        {(field) => (
          <Field data-invalid={field.state.meta.errors.length > 0}>
            <FieldLabel htmlFor={field.name}>Opening stock location</FieldLabel>
            <AsyncCombobox<Location>
              id={field.name}
              endpoint="/locations"
              queryKey="stock-entry-locations"
              searchField="name"
              filters={STOCK_FILTERS}
              placeholder="Search location..."
              emptyMessage="No locations found."
              toOption={(location) => ({
                value: location.id,
                label: location.name,
              })}
              getValueLabel={(id) =>
                id === stockDefault?.id ? stockDefault.name : null
              }
              value={field.state.value || null}
              onValueChange={(locationId) =>
                field.handleChange(locationId ?? '')
              }
            />
            <FieldError errors={field.state.meta.errors} />
          </Field>
        )}
      </form.Field>

      <form.Field name="sizes" mode="array">
        {(sizesField) => (
          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <FieldLabel>Sizes</FieldLabel>
              <span className="text-xs text-muted-foreground">
                Leave the quantity blank for a size with no stock yet.
              </span>
            </div>
            {sizesField.state.value.map((size, index) => (
              <div
                key={size.key}
                // Every input keeps a label for screen readers; only the
                // first row shows them, as column headings.
                className={
                  index === 0
                    ? 'grid grid-cols-[1fr_8rem_7rem_auto] items-start gap-2'
                    : 'grid grid-cols-[1fr_8rem_7rem_auto] items-start gap-2 [&_[data-slot=field-label]]:sr-only'
                }
              >
                <TextField
                  form={form}
                  name={`sizes[${index}].name`}
                  label={index === 0 ? 'Name' : `Size ${index + 1} name`}
                />
                <TextField
                  form={form}
                  name={`sizes[${index}].sku`}
                  label={index === 0 ? 'SKU' : `Size ${index + 1} SKU`}
                />
                <NumberField
                  form={form}
                  name={`sizes[${index}].quantity`}
                  label={
                    index === 0 ? 'Quantity' : `Size ${index + 1} quantity`
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  className={index === 0 ? 'mt-6' : ''}
                  disabled={sizesField.state.value.length === 1}
                  onClick={() => sizesField.removeValue(index)}
                  aria-label={`Remove size ${index + 1}`}
                >
                  <XIcon className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              type="button"
              className="w-full border-dashed"
              onClick={() =>
                sizesField.pushValue(
                  createEmptySize(sizeName(form.state.values.name, '')),
                )
              }
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add Another Size
            </Button>
          </div>
        )}
      </form.Field>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <form.Subscribe selector={(state) => state.values.sizes.length}>
          {(count) => (
            <Button type="submit" disabled={mutation.isPending}>
              Create Family with {count} Size{count === 1 ? '' : 's'}
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  )
}
