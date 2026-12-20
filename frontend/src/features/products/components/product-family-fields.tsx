import { useState } from 'react'
import { PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { NumberField } from '@/components/form/fields'
import type { AnyFormApi } from '@/components/form/fields'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { CURRENCY } from '@/lib/currency'
import { useProductFamily } from '../hooks/use-product-families'
import { needsOwnPrice } from '../types/product-form'
import type { ProductFamily } from '../types/product-family'
import { ProductFamilyDialog } from './product-family-dialog'

/**
 * The family picker and the price that depends on it. In a family, the
 * product follows the family's price unless "own price" is ticked; outside
 * one, it always prices itself. The form must carry `familyId`, `ownPrice`
 * and `unitPrice`.
 */
export function ProductFamilyFields({ form }: { form: AnyFormApi }) {
  return (
    <form.Subscribe
      selector={(state: any) =>
        [state.values.familyId, state.values.ownPrice] as const
      }
    >
      {([familyId, ownPrice]: readonly [string, boolean]) => (
        <div className="space-y-4">
          <FamilyPicker form={form} familyId={familyId} />
          {familyId && (
            <div className="space-y-2">
              <FamilyPrice familyId={familyId} />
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
                      Give this size its own price
                    </FieldLabel>
                  </div>
                )}
              </form.Field>
            </div>
          )}
          {needsOwnPrice({ familyId, ownPrice }) && (
            <NumberField
              form={form}
              name="unitPrice"
              label="Price"
              unit={CURRENCY}
            />
          )}
        </div>
      )}
    </form.Subscribe>
  )
}

function FamilyPicker({
  form,
  familyId,
}: {
  form: AnyFormApi
  familyId: string
}) {
  // Names the stored family before its row is on a loaded page (edit forms).
  const { data: selected } = useProductFamily(familyId)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<ProductFamily | null>(null)
  return (
    <form.Field name="familyId">
      {(field: any) => (
        <Field data-invalid={field.state.meta.errors.length > 0}>
          <FieldLabel htmlFor={field.name}>Family (sizes / colours)</FieldLabel>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <AsyncCombobox<ProductFamily>
                id={field.name}
                endpoint="/product-families"
                queryKey="product-family-picker"
                searchField="name"
                placeholder="No family — search to pick one..."
                emptyMessage="No families found."
                toOption={(family) => ({
                  value: family.id,
                  label: family.name,
                })}
                getValueLabel={(value) =>
                  value === selected?.id
                    ? selected.name
                    : value === created?.id
                      ? created.name
                      : null
                }
                value={field.state.value || null}
                onValueChange={(value) => field.handleChange(value ?? '')}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreating(true)}
            >
              <PlusIcon className="size-3.5" />
              New Family
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Sizes of one product (S, M, L…) share a family, so a package can
            offer any of them.
          </p>
          <FieldError errors={field.state.meta.errors} />
          <ProductFamilyDialog
            family={creating ? 'new' : null}
            onOpenChange={setCreating}
            onSaved={(family) => {
              setCreated(family)
              field.handleChange(family.id)
            }}
          />
        </Field>
      )}
    </form.Field>
  )
}

function FamilyPrice({ familyId }: { familyId: string }) {
  const { data: family } = useProductFamily(familyId)
  return (
    <p className="text-xs text-muted-foreground">
      Family price:{' '}
      <span className="font-medium text-foreground tabular-nums">
        {family ? `${CURRENCY} ${family.unitPrice.toFixed(2)}` : '…'}
      </span>
    </p>
  )
}
