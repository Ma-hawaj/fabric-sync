import { useForm } from '@tanstack/react-form'
import * as React from 'react'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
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
import { TextField } from '@/components/form/fields'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { StockEntryRow } from './stock-entry-row'
import { ColourPriceFields } from './colour-price-fields'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { UNITS } from '../data/inventory-options'
import { useAddStock } from '../hooks/use-add-stock'
import { inventoryFormSchema } from '../lib/inventory-schema'
import {
  createEmptyInventoryForm,
  createEmptyStockEntry,
} from '../types/inventory-form'
import type { StockEntryMode } from '../types/inventory-form'
import type { Material } from '../types/inventory'

/** The family a new colour joins, and the unit its colours are sold in. */
export interface NewColourTarget {
  familyId: string
  familyName: string
  unit: string | null
}

function materialOptionLabel(material: Material) {
  return material.sku ? `${material.name} (${material.sku})` : material.name
}

export function AddStockDialog({
  open,
  onOpenChange,
  material,
  colourOf,
  mode,
}: {
  open: boolean
  material?: Material | null
  // Fixes the form to stocking an existing material or registering a new
  // one, hiding the choice; left out, staff pick.
  mode?: StockEntryMode
  // Registers a new colour in this family: the family and its unit are
  // carried over and the colour follows the family's price by default.
  colourOf?: NewColourTarget | null
  onOpenChange: (open: boolean) => void
}) {
  const title = colourOf
    ? 'Add Colour'
    : !material && mode === 'existing'
      ? 'Receive Stock'
      : 'Add Stock'
  const description = colourOf
    ? `Add a new colour to the ${colourOf.familyName} family. It sells at the family price unless you give it its own.`
    : material
      ? `Add stock for ${materialOptionLabel(material)} across one or more locations.`
      : mode === 'existing'
        ? 'Receive stock for an existing material, across one or more locations at once.'
        : 'Add stock to an existing material or register a new material, across one or more locations at once.'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open && (
          <AddStockForm
            key={
              colourOf
                ? `colour-${colourOf.familyId}`
                : (material?.id ?? 'new-stock')
            }
            material={colourOf ? null : material}
            colourOf={colourOf}
            fixedMode={mode}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

export function AddStockForm({
  onClose,
  material,
  colourOf,
  fixedMode,
}: {
  onClose: () => void
  material?: Material | null
  colourOf?: NewColourTarget | null
  fixedMode?: StockEntryMode
}) {
  const addStock = useAddStock()

  const form = useForm({
    defaultValues: {
      ...createEmptyInventoryForm(),
      materialId: material?.id ?? '',
      ...(fixedMode && { mode: fixedMode }),
      ...(colourOf && {
        mode: 'new' as const,
        familyId: colourOf.familyId,
        unit: colourOf.unit ?? 'meters',
      }),
    },
    validators: { onSubmit: inventoryFormSchema },
    onSubmit: async ({ value }) => {
      const pending = addStock.mutateAsync(value)
      toast.promise(pending, {
        loading:
          value.mode === 'existing' ? 'Adding stock...' : 'Adding material...',
        success: value.mode === 'existing' ? 'Stock added.' : 'Material added.',
        // A refusal explains itself (say, a colour following a family that
        // has no price yet), a 409 is a SKU another material already uses, and
        // anything else gets the generic retry message.
        error: (error) => {
          if (error instanceof ApiError && error.status === 409)
            return 'Another material already has this SKU. Use a different one.'
          return error instanceof ApiError && error.status === 400
            ? error.message
            : 'Could not save this stock. Please try again.'
        },
      })

      try {
        await pending
      } catch {
        return
      }
      onClose()
    },
  })

  // The default location pre-fills the first stock row when it holds stock.
  // Only row zero, and only while empty — further "Add Another Location" rows
  // stay blank (each location may appear once), and a choice already made is
  // never overwritten by a late-arriving default.
  const stockDefault = useApplicableDefaultLocation('stock')
  React.useEffect(() => {
    if (stockDefault && form.state.values.entries[0]?.locationId === '') {
      form.setFieldValue(
        'entries[0].locationId' as never,
        stockDefault.id as never,
      )
    }
  }, [stockDefault, form])

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void form.handleSubmit()
      }}
      className="space-y-4"
    >
      <div className="space-y-4">
        {!material && !colourOf && !fixedMode && (
          <form.Field name="mode">
            {(modeField) => (
              <SegmentedOptions
                options={['Add to Existing Material', 'New Material']}
                value={
                  modeField.state.value === 'existing'
                    ? 'Add to Existing Material'
                    : 'New Material'
                }
                onChange={(label) =>
                  modeField.handleChange(
                    (label === 'Add to Existing Material'
                      ? 'existing'
                      : 'new') satisfies StockEntryMode,
                  )
                }
                columns={2}
              />
            )}
          </form.Field>
        )}

        {!material && (
          <form.Subscribe selector={(state) => state.values.mode}>
            {(mode) =>
              mode === 'existing' ? (
                <form.Field name="materialId">
                  {(field) => (
                    <Field data-invalid={field.state.meta.errors.length > 0}>
                      <FieldLabel htmlFor={field.name}>Material</FieldLabel>
                      <AsyncCombobox<Material>
                        id={field.name}
                        endpoint="/materials"
                        queryKey="inventory-material-picker"
                        searchField={['name', 'sku']}
                        placeholder="Search material by name or SKU..."
                        emptyMessage="No materials found."
                        toOption={(option) => ({
                          value: option.id,
                          label: materialOptionLabel(option),
                        })}
                        value={field.state.value || null}
                        onValueChange={(materialId) =>
                          field.handleChange(materialId ?? '')
                        }
                      />
                      <FieldError errors={field.state.meta.errors} />
                    </Field>
                  )}
                </form.Field>
              ) : (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <TextField form={form} name="name" label="Name" />
                    <TextField form={form} name="sku" label="SKU" />
                  </div>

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
              )
            }
          </form.Subscribe>
        )}

        <form.Subscribe selector={(state) => state.values.mode}>
          {(mode) =>
            mode === 'new' && (
              <ColourPriceFields form={form} lockFamily={Boolean(colourOf)} />
            )
          }
        </form.Subscribe>

        <form.Field name="entries">
          {(entriesField) => (
            <div className="space-y-3">
              <FieldLabel>Locations</FieldLabel>
              {entriesField.state.value.map((entry, index) => (
                <StockEntryRow
                  key={entry.key}
                  form={form as never}
                  entryIndex={index}
                  removable={entriesField.state.value.length > 1}
                  onRemove={() => entriesField.removeValue(index)}
                />
              ))}
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => entriesField.pushValue(createEmptyStockEntry())}
                className="w-full border-dashed"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                Add Another Location
              </Button>
            </div>
          )}
        </form.Field>
      </div>

      <form.Subscribe
        selector={(state) => [state.submissionAttempts, state.isValid] as const}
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

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={addStock.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
