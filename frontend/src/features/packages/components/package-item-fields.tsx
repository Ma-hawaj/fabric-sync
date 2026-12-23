import { PlusIcon, XIcon } from 'lucide-react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { NumberField } from '@/components/form/fields'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { productOptionLabel } from '@/features/products/types/product'
import type { Product } from '@/features/products/types/product'
import type { ProductFamily } from '@/features/products/types/product-family'
import { createEmptyPackageOption } from '../types/package-form'
import type {
  PackageOptionDraft,
  PackageProductDraft,
} from '../types/package-form'

interface PickerProps {
  form: any
  /** The draft holding `productId` and `familyId`, e.g. `products[0]`. */
  base: string
  kind: PackageOptionDraft['kind']
  /** The name behind an id saved with the package, before it is re-picked. */
  savedName: (id: string) => string | null
}

/** Searches products, or the families an "any size of" entry can name. */
function ProductOrFamilyPicker({ form, base, kind, savedName }: PickerProps) {
  const family = kind === 'family'
  return (
    <form.Field name={`${base}.${family ? 'familyId' : 'productId'}` as never}>
      {(field: any) => {
        const shared = {
          id: field.name,
          searchField: 'name',
          getValueLabel: savedName,
          value: field.state.value || null,
          onValueChange: (id: string | null) => field.handleChange(id ?? ''),
        }
        return (
          <Field data-invalid={field.state.meta.errors.length > 0}>
            <FieldLabel htmlFor={field.name}>
              {family ? 'Any size of' : 'Product'}
            </FieldLabel>
            {family ? (
              <AsyncCombobox<ProductFamily>
                {...shared}
                endpoint="/product-families"
                queryKey="package-product-family"
                toOption={(item) => ({ value: item.id, label: item.name })}
                placeholder="Search product family..."
                emptyMessage="No families found."
              />
            ) : (
              <AsyncCombobox<Product>
                {...shared}
                endpoint="/products"
                queryKey="package-product"
                toOption={(item) => ({
                  value: item.id,
                  label: productOptionLabel(item),
                })}
                placeholder="Search product by name..."
                emptyMessage="No products found."
              />
            )}
            <FieldError errors={field.state.meta.errors} />
          </Field>
        )
      }}
    </form.Field>
  )
}

interface PackageItemFieldsProps {
  form: any
  index: number
  kind: PackageProductDraft['kind']
  savedName: (id: string) => string | null
  onRemove: () => void
}

/** One item of a package: a product, any size of a family, or a choice. */
export function PackageItemFields({
  form,
  index,
  kind,
  savedName,
  onRemove,
}: PackageItemFieldsProps) {
  const base = `products[${index}]`
  const quantity = (
    <NumberField form={form} name={`${base}.quantity`} label="Qty" step="any" />
  )
  const remove = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={`Remove product ${index + 1}`}
      onClick={onRemove}
    >
      <XIcon className="size-4" />
    </Button>
  )

  if (kind !== 'choice') {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)_6rem_auto] items-end gap-3">
        <ProductOrFamilyPicker
          form={form}
          base={base}
          kind={kind}
          savedName={savedName}
        />
        {quantity}
        {remove}
      </div>
    )
  }

  return (
    <div
      role="group"
      aria-label={`Choice ${index + 1}`}
      className="space-y-3 rounded-lg border border-border/60 p-3"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_6rem_auto] items-end gap-3">
        <div>
          <p className="text-sm font-medium">Choice of</p>
          <p className="text-xs text-muted-foreground">
            Staff pick one of these for each piece.
          </p>
        </div>
        {quantity}
        {remove}
      </div>
      <form.Field name={`${base}.options` as never} mode="array">
        {(optionsField: any) => (
          <div className="space-y-3">
            {optionsField.state.value.map(
              (option: PackageOptionDraft, optionIndex: number) => (
                <div key={option.key} className="space-y-3">
                  {optionIndex > 0 && (
                    <p className="text-xs text-muted-foreground">or</p>
                  )}
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
                    <ProductOrFamilyPicker
                      form={form}
                      base={`${base}.options[${optionIndex}]`}
                      kind={option.kind}
                      savedName={savedName}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove option ${optionIndex + 1}`}
                      onClick={() => optionsField.removeValue(optionIndex)}
                    >
                      <XIcon className="size-4" />
                    </Button>
                  </div>
                </div>
              ),
            )}
            <FieldError errors={optionsField.state.meta.errors} />
            <div className="flex flex-wrap gap-2">
              {(['product', 'family'] as const).map((option) => (
                <Button
                  key={option}
                  variant="outline"
                  size="sm"
                  type="button"
                  className="border-dashed"
                  onClick={() =>
                    optionsField.pushValue(createEmptyPackageOption(option))
                  }
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  {option === 'family' ? 'Or Any Size of...' : 'Or a Product'}
                </Button>
              ))}
            </div>
          </div>
        )}
      </form.Field>
    </div>
  )
}
