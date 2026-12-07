import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { NumberField } from '@/components/form/fields'
import type { AnyFormApi } from '@/components/form/fields'
import { CURRENCY } from '@/lib/currency'
import { needsOwnPrice } from '../lib/colour-pricing'
import type { MaterialFamily } from '../types/material-family'

// Base UI's Select can't hold an empty value, so "no family" rides a sentinel.
const NO_FAMILY = '__none__'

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
 * itself. The form must carry `familyId`, `ownPrice` and the three prices.
 */
export function ColourPriceFields({
  form,
  families,
  lockFamily = false,
}: {
  form: AnyFormApi
  families: MaterialFamily[]
  // Adding a colour to a known family: the family is fixed, not a choice.
  lockFamily?: boolean
}) {
  const items = [
    { value: NO_FAMILY, label: 'No family' },
    ...families.map((family) => ({ value: family.id, label: family.name })),
  ]
  return (
    <div className="space-y-4">
      <form.Field name="familyId">
        {(field: any) => (
          <Field data-invalid={field.state.meta.errors.length > 0}>
            <FieldLabel htmlFor={field.name}>Family</FieldLabel>
            <Select
              items={items}
              value={field.state.value || NO_FAMILY}
              disabled={lockFamily}
              onValueChange={(value: string | null) =>
                field.handleChange(!value || value === NO_FAMILY ? '' : value)
              }
            >
              <SelectTrigger id={field.name} className="w-full">
                <SelectValue placeholder="No family" />
              </SelectTrigger>
              <SelectContent>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError errors={field.state.meta.errors} />
          </Field>
        )}
      </form.Field>

      <form.Subscribe
        selector={(state: any) =>
          [state.values.familyId, state.values.ownPrice] as const
        }
      >
        {([familyId, ownPrice]: readonly [string, boolean]) => {
          const family = families.find((option) => option.id === familyId)
          return (
            <div className="space-y-3">
              <p className="text-sm font-medium">
                Garment prices incl. VAT ({CURRENCY})
              </p>
              {familyId && (
                <>
                  <p className="text-xs text-muted-foreground">
                    Family price (junior · normal · large):{' '}
                    <span className="font-medium text-foreground tabular-nums">
                      {family ? familyPriceLabel(family) : '…'}
                    </span>
                  </p>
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
                </>
              )}
              {needsOwnPrice({ familyId, ownPrice }) && (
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
          )
        }}
      </form.Subscribe>
    </div>
  )
}
