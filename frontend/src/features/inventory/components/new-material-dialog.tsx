import { useForm } from '@tanstack/react-form'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { NumberField, TextField } from '@/components/form/fields'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { ApiError } from '@/lib/api'
import { CURRENCY } from '@/lib/currency'
import { STOCK_FILTERS } from '@/features/locations/lib/location-filters'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import type { Location } from '@/features/locations/types/location'
import { UNITS } from '../data/inventory-options'
import { useCreateFamilyWithColours } from '../hooks/use-material-families'
import {
  createEmptyColour,
  createEmptyNewFamilyForm,
  newFamilySchema,
  nextColourName,
  uniqueColourName,
} from '../lib/new-family-schema'
import { AddStockForm } from './add-stock-dialog'

const SINGLE = 'Single Material'
const FAMILY = 'Family with Colours'

/**
 * Registers new fabric: either one material, or a whole family with its
 * colours in one save — the family's price is entered once and every colour
 * follows it.
 */
export function NewMaterialDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [kind, setKind] = useState(FAMILY)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New Material</DialogTitle>
          <DialogDescription>
            {kind === FAMILY
              ? 'Create a fabric family and its colours together. Every colour sells at the family price.'
              : 'Register one material that is not part of a family, or add a single colour to one.'}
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
              <AddStockForm
                fixedMode="new"
                onClose={() => onOpenChange(false)}
              />
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function NewFamilyForm({ onClose }: { onClose: () => void }) {
  const mutation = useCreateFamilyWithColours()
  const form = useForm({
    defaultValues: createEmptyNewFamilyForm(),
    validators: { onSubmit: newFamilySchema },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync(value)
      toast.promise(pending, {
        loading: 'Creating family...',
        success: (family) =>
          `${family.name} created with ${family.colourCount} colour${family.colourCount === 1 ? '' : 's'}.`,
        error: (error) =>
          error instanceof ApiError && error.status === 409
            ? 'A family with this name already exists.'
            : error instanceof ApiError
              ? error.message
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

  // The first colour's name follows the family name until it is typed over.
  const syncFirstColour = (previous: string, next: string) => {
    const first = form.state.values.colours[0]
    if (
      form.state.values.colours.length === 1 &&
      (first.name === '' || first.name === nextColourName(previous, 0))
    )
      form.setFieldValue(
        'colours[0].name' as never,
        nextColourName(next, 0) as never,
      )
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
                aria-invalid={field.state.meta.errors.length > 0}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  syncFirstColour(field.state.value, event.target.value)
                  field.handleChange(event.target.value)
                }}
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>
        <form.Field name="unit">
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor={field.name}>Unit</FieldLabel>
              <Select
                value={field.state.value}
                onValueChange={(value: string | null) =>
                  field.handleChange(value ?? '')
                }
              >
                <SelectTrigger id={field.name} className="w-full">
                  <SelectValue placeholder="Select unit..." />
                </SelectTrigger>
                <SelectContent>
                  {UNITS.map((unit) => (
                    <SelectItem key={unit} value={unit}>
                      {unit}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>
      </div>

      <div className="space-y-3">
        <p className="text-sm font-medium">
          Family price incl. VAT ({CURRENCY})
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <NumberField form={form} name="juniorPrice" label="Junior price" />
          <NumberField form={form} name="normalPrice" label="Normal price" />
          <NumberField form={form} name="largePrice" label="Large price" />
        </div>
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

      <form.Field name="colours" mode="array">
        {(coloursField) => (
          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <FieldLabel>Colours</FieldLabel>
              <span className="text-xs text-muted-foreground">
                Leave the quantity blank for a colour with no stock yet.
              </span>
            </div>
            {coloursField.state.value.map((colour, index) => (
              <div
                key={colour.key}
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
                  name={`colours[${index}].name`}
                  label={index === 0 ? 'Name' : `Colour ${index + 1} name`}
                />
                <TextField
                  form={form}
                  name={`colours[${index}].sku`}
                  label={index === 0 ? 'SKU' : `Colour ${index + 1} SKU`}
                />
                <NumberField
                  form={form}
                  name={`colours[${index}].quantity`}
                  label={
                    index === 0 ? 'Quantity' : `Colour ${index + 1} quantity`
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  className={index === 0 ? 'mt-6' : ''}
                  disabled={coloursField.state.value.length === 1}
                  onClick={() => coloursField.removeValue(index)}
                  aria-label={`Remove colour ${index + 1}`}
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
                coloursField.pushValue(
                  createEmptyColour(
                    uniqueColourName(
                      form.state.values.name,
                      coloursField.state.value.map((colour) => colour.name),
                    ),
                  ),
                )
              }
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add Another Colour
            </Button>
          </div>
        )}
      </form.Field>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <form.Subscribe selector={(state) => state.values.colours.length}>
          {(count) => (
            <Button type="submit" disabled={mutation.isPending}>
              Create Family with {count} Colour{count === 1 ? '' : 's'}
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  )
}
