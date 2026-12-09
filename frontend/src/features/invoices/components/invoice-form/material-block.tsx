import { useEffect, useState } from 'react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { NumberField } from '@/components/form/fields'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { CURRENCY } from '@/lib/currency'
import type { InvoiceFormApi } from '../../types/invoice-form'
import type { Material, MaterialLocationStock } from '../../types/materials'
import { materialStockAvailable } from '../../types/materials'
import { computeProductLineTotal } from '../../lib/invoice-pricing'
import type { PickerFilter } from '@/lib/async-combobox'
import { GrossVatHint } from './gross-vat-hint'
import { InvoiceLineItem } from './invoice-line-item'

// Only materials with stock at some active, stock-holding location — the same
// rule `materialStockAvailable` applies to the "Sold From" picker — so an
// out-of-stock material can't be chosen in the first place.
const IN_STOCK_MATERIAL_FILTER: readonly PickerFilter[] = [
  { id: 'inStockAt', value: '', variant: 'text', operator: 'isNotEmpty' },
]

interface MaterialBlockProps {
  form: InvoiceFormApi
  lineIndex: number
  onMaterialPicked: (material: Material | null) => void
  initialMaterialForId: (id: string) => Material | null
  materialLabelForId: (id: string) => string | null
  onRemove: () => void
}

export function MaterialBlock({
  form,
  lineIndex,
  onMaterialPicked,
  initialMaterialForId,
  materialLabelForId,
  onRemove,
}: MaterialBlockProps) {
  const base = `materials[${lineIndex}]`
  const stored = form.state.values.materials[lineIndex]
  const [picked, setPicked] = useState<Material | null>(() =>
    initialMaterialForId(stored.materialId),
  )
  const stockDefault = useApplicableDefaultLocation('stock')
  useEffect(() => {
    const locations = picked?.locations.filter(materialStockAvailable) ?? []
    const preferred =
      locations.find((stock) => stock.locationId === stockDefault?.id) ??
      (locations.length === 1 ? locations[0] : null)
    if (preferred && !form.state.values.materials[lineIndex]?.branchId) {
      form.setFieldValue(
        `${base}.branchId` as never,
        preferred.locationId as never,
      )
    }
  }, [stockDefault, picked, form, lineIndex, base])

  return (
    <InvoiceLineItem kind="material" lineIndex={lineIndex} onRemove={onRemove}>
      <div className="grid min-w-0 gap-3 @md/invoice-line:grid-cols-2 @4xl/invoice-line:grid-cols-[minmax(0,1.5fr)_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <form.Field name={`${base}.materialId` as never}>
          {(field: any) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor={field.name}>Material</FieldLabel>
              <AsyncCombobox<Material>
                id={field.name}
                endpoint="/materials"
                queryKey="invoice-material"
                searchField="name"
                filters={IN_STOCK_MATERIAL_FILTER}
                toOption={(material) => ({
                  value: material.id,
                  label: material.name,
                })}
                getValueLabel={materialLabelForId}
                value={field.state.value || null}
                onValueChange={(id) => {
                  field.handleChange(id ?? '')
                  form.setFieldValue(`${base}.branchId` as never, '' as never)
                }}
                onSelectRow={(material) => {
                  setPicked(material)
                  onMaterialPicked(material)
                }}
                placeholder="Search material..."
                emptyMessage="No materials in stock."
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>
        <form.Field name={`${base}.branchId` as never}>
          {(field: any) => {
            // Preserve a saved location even when this sale exhausted its stock.
            const locations =
              picked?.locations.filter(
                (stock) =>
                  materialStockAvailable(stock) ||
                  stock.locationId === field.state.value,
              ) ?? []
            const selected =
              locations.find(
                (stock) => stock.locationId === field.state.value,
              ) ?? null
            const locationLabel = (stock: MaterialLocationStock) =>
              `${stock.location} — ${stock.quantity} ${picked?.unit ?? ''}`
            return (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor={field.name}>Sold From</FieldLabel>
                <Combobox
                  items={locations}
                  itemToStringLabel={locationLabel}
                  isItemEqualToValue={(
                    a: MaterialLocationStock,
                    b: MaterialLocationStock,
                  ) => a.locationId === b.locationId}
                  value={selected}
                  onValueChange={(location: MaterialLocationStock | null) =>
                    field.handleChange(location?.locationId ?? '')
                  }
                >
                  <ComboboxInput
                    id={field.name}
                    placeholder="Search location..."
                    className="w-full"
                    showClear
                  />
                  <ComboboxContent>
                    <ComboboxEmpty>
                      {picked
                        ? 'This material has no stock available.'
                        : 'Pick a material first.'}
                    </ComboboxEmpty>
                    <ComboboxList>
                      {(stock: MaterialLocationStock) => (
                        <ComboboxItem key={stock.locationId} value={stock}>
                          {locationLabel(stock)}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
                {picked && selected && (
                  <p className="text-xs text-muted-foreground">
                    Available: {selected.quantity} {picked.unit}
                  </p>
                )}
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )
          }}
        </form.Field>
        <NumberField
          form={form}
          name={`${base}.quantity`}
          label={`Quantity${picked ? ` (${picked.unit})` : ''}`}
        />
        <NumberField
          form={form}
          name={`${base}.unitPrice`}
          label={`Price per unit, incl. VAT (${CURRENCY})`}
        />
      </div>
      <form.Subscribe
        selector={(state: any) => state.values.materials[lineIndex]}
      >
        {(line: any) =>
          line && (
            <div className="text-sm">
              Line total: {CURRENCY} {computeProductLineTotal(line).toFixed(2)}
              <GrossVatHint gross={computeProductLineTotal(line)} />
            </div>
          )
        }
      </form.Subscribe>
    </InvoiceLineItem>
  )
}
