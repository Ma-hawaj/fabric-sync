import { useCallback } from 'react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { STOCK_FILTERS } from '@/features/locations/lib/location-filters'
import type { Location } from '@/features/locations/types/location'
import { productStockAt } from '@/features/products/types/product'
import type { Product } from '@/features/products/types/product'
import type { AsyncComboboxOption } from '@/lib/async-combobox'
import type { InvoiceFormApi } from '../../types/invoice-form'

/**
 * A sold-from entry, with the product's stock there when known. `held` keeps
 * empty locations choosable: a saved sale may be what emptied them.
 */
export function soldFromOption(
  location: Location,
  product: Product | null,
  held = false,
): AsyncComboboxOption {
  const option = { value: location.id, label: location.name }
  if (!product) return option
  const stock = productStockAt(product, location.id)
  if (stock > 0) return { ...option, hint: `${stock} available` }
  return held ? option : { ...option, disabled: true, hint: 'Out of stock' }
}

interface SoldFromFieldProps {
  form: InvoiceFormApi
  /** Path of the location id in the form. */
  name: string
  /** What is being sold, read out after the label where fields repeat. */
  itemName?: string
  /** The product with every location's stock, once it is known. */
  product: Product | null
  held?: boolean
  /** Stock at the chosen location, or null while unknown. */
  availableAt: (branchId: string) => number | null
  className?: string
  onLocationPicked: (location: Location) => void
  locationLabelForId: (id: string) => string | null
}

/** Where a product line's stock comes off. */
export function SoldFromField({
  form,
  name,
  itemName,
  product,
  held,
  availableAt,
  className,
  onLocationPicked,
  locationLabelForId,
}: SoldFromFieldProps) {
  const toOption = useCallback(
    (location: Location) => soldFromOption(location, product, held),
    [product, held],
  )
  return (
    <form.Field name={name as never}>
      {(field: any) => {
        const available = field.state.value
          ? availableAt(field.state.value)
          : null
        return (
          <Field
            data-invalid={field.state.meta.errors.length > 0}
            className={className}
          >
            <FieldLabel htmlFor={field.name}>
              Sold From
              {itemName && <span className="sr-only"> for {itemName}</span>}
            </FieldLabel>
            <AsyncCombobox<Location>
              id={field.name}
              endpoint="/locations"
              queryKey="invoice-sold-from"
              searchField="name"
              filters={STOCK_FILTERS}
              toOption={toOption}
              getValueLabel={locationLabelForId}
              value={field.state.value || null}
              onValueChange={(id) => field.handleChange(id ?? '')}
              onSelectRow={(location) => {
                if (location) onLocationPicked(location)
              }}
              placeholder="Search location..."
              emptyMessage="No locations found."
            />
            {available !== null && (
              <p className="text-xs text-muted-foreground">
                Available: {available}
              </p>
            )}
            <FieldError errors={field.state.meta.errors} />
          </Field>
        )
      }}
    </form.Field>
  )
}
