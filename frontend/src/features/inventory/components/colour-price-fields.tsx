import { useEffect } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { NumberField } from '@/components/form/fields'
import type { AnyFormApi } from '@/components/form/fields'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { CURRENCY } from '@/lib/currency'
import { useMaterialFamily } from '../hooks/use-material-families'
import { needsOwnPrice } from '../lib/colour-pricing'
import type { MaterialFamily } from '../types/material-family'

export function familyPriceLabel(family: {
  juniorPrice: number | null
  normalPrice: number | null
  largePrice: number | null
}) {
  if (family.normalPrice == null) return 'No price set'
  return [family.juniorPrice, family.normalPrice, family.largePrice]
    .map((price) => price?.toFixed(2))
    .join(' · ')
}

/**
 * The family picker and the price fields that depend on it, shared by the
 * new-material and edit-material forms. In a family, the colour follows the
 * family's price unless "own price" is ticked; outside one, it always prices
 * itself, as does a colour of a family with no price yet. The form must carry
 * `familyId`, `ownPrice`, `familyPriced` and the three prices.
 */
export function ColourPriceFields({
  form,
  lockFamily = false,
}: {
  form: AnyFormApi
  // Adding a colour to a known family: the family is fixed, not a choice.
  lockFamily?: boolean
}) {
  return (
    <form.Subscribe
      selector={(state: any) =>
        [
          state.values.familyId,
          state.values.ownPrice,
          state.values.familyPriced,
        ] as const
      }
    >
      {([familyId, ownPrice, familyPriced]: readonly [
        string,
        boolean,
        boolean,
      ]) => (
        <div className="space-y-4">
          <SyncFamilyPriced form={form} familyId={familyId} />
          <FamilyPicker form={form} familyId={familyId} disabled={lockFamily} />
          <div className="space-y-3">
            <p className="text-sm font-medium">
              Garment prices incl. VAT ({CURRENCY})
            </p>
            {familyId && (
              <>
                <FamilyPrice familyId={familyId} />
                {familyPriced ? (
                  <form.Field name="ownPrice">
                    {(field: any) => (
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id={field.name}
                          checked={field.state.value}
                          onCheckedChange={(checked) =>
                            field.handleChange(checked === true)
                          }
                        />
                        <FieldLabel htmlFor={field.name}>
                          Give this colour its own price
                        </FieldLabel>
                      </div>
                    )}
                  </form.Field>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    This family has no price yet, so this colour needs its own.
                  </p>
                )}
              </>
            )}
            {needsOwnPrice({ familyId, ownPrice, familyPriced }) && (
              <div className="grid gap-3 sm:grid-cols-3">
                <NumberField
                  form={form}
                  name="juniorPrice"
                  label="Junior price"
                />
                <NumberField
                  form={form}
                  name="normalPrice"
                  label="Normal price"
                />
                <NumberField
                  form={form}
                  name="largePrice"
                  label="Large price"
                />
              </div>
            )}
          </div>
        </div>
      )}
    </form.Subscribe>
  )
}

/**
 * Keeps the form's `familyPriced` in step with the picked family, so the
 * schema can insist on the colour's own prices when the family has none.
 * Until the family loads it is assumed priced, as the backend checks anyway.
 */
function SyncFamilyPriced({
  form,
  familyId,
}: {
  form: AnyFormApi
  familyId: string
}) {
  const { data: family } = useMaterialFamily(familyId)
  const priced = !familyId || !family || family.normalPrice != null
  useEffect(() => {
    if (form.state.values.familyPriced !== priced)
      form.setFieldValue('familyPriced', priced)
  }, [form, priced])
  return null
}

function FamilyPicker({
  form,
  familyId,
  disabled,
}: {
  form: AnyFormApi
  familyId: string
  disabled: boolean
}) {
  // Names the stored family before its row is on a loaded page (edit forms).
  const { data: selected } = useMaterialFamily(familyId)
  return (
    <form.Field name="familyId">
      {(field: any) => (
        <Field data-invalid={field.state.meta.errors.length > 0}>
          <FieldLabel htmlFor={field.name}>Family</FieldLabel>
          <AsyncCombobox<MaterialFamily>
            id={field.name}
            endpoint="/material-families"
            queryKey="material-family-picker"
            searchField="name"
            placeholder="No family — search to pick one..."
            emptyMessage="No families found."
            toOption={(family) => ({ value: family.id, label: family.name })}
            getValueLabel={(value) =>
              value === selected?.id ? selected.name : null
            }
            value={field.state.value || null}
            onValueChange={(value) => field.handleChange(value ?? '')}
            disabled={disabled}
          />
          <FieldError errors={field.state.meta.errors} />
        </Field>
      )}
    </form.Field>
  )
}

function FamilyPrice({ familyId }: { familyId: string }) {
  const { data: family } = useMaterialFamily(familyId)
  return (
    <p className="text-xs text-muted-foreground">
      Family price (junior · normal · large):{' '}
      <span className="font-medium text-foreground tabular-nums">
        {family ? familyPriceLabel(family) : '…'}
      </span>
    </p>
  )
}
