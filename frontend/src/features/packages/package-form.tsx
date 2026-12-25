import { useForm } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { PlusIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { NumberField, TextField } from '@/components/form/fields'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { useMaterials } from '@/features/invoices/hooks/use-materials'
import { productOptionLabel } from '@/features/products/types/product'
import type { Product } from '@/features/products/types/product'
import type { ProductFamily } from '@/features/products/types/product-family'
import { ApiError } from '@/lib/api'
import { CURRENCY } from '@/lib/currency'
import { usePackage } from './hooks/use-package'
import {
  packagePayload,
  useCreatePackage,
  useUpdatePackage,
} from './hooks/use-save-package'
import { packageFormSchema } from './lib/package-schema'
import {
  createEmptyPackageForm,
  createEmptyPackageProduct,
  packageToFormValues,
} from './types/package-form'
import type { PackageFormValues } from './types/package-form'
import { fabricInRange } from './types/package'
import type { Package } from './types/package'

export function PackageFormPage({ packageId }: { packageId?: string }) {
  const { data: existing, isLoading, isError } = usePackage(packageId ?? null)

  if (packageId && isLoading) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        Loading package...
      </div>
    )
  }
  if (packageId && (isError || !existing)) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        That package could not be found.
      </div>
    )
  }
  return <PackageForm key={existing?.id ?? 'new'} existing={existing} />
}

function PackageForm({ existing }: { existing?: Package }) {
  const navigate = useNavigate()
  const createPackage = useCreatePackage()
  const updatePackage = useUpdatePackage()
  const mutation = existing ? updatePackage : createPackage
  const { data: materials } = useMaterials()

  const defaultValues: PackageFormValues = existing
    ? packageToFormValues(existing)
    : createEmptyPackageForm()
  const form = useForm({
    defaultValues,
    validators: { onSubmit: packageFormSchema },
    onSubmit: async ({ value }) => {
      const pending = existing
        ? updatePackage.mutateAsync({
            id: existing.id,
            ...packagePayload(value),
          })
        : createPackage.mutateAsync(value)

      toast.promise(pending, {
        loading: existing ? 'Saving package...' : 'Adding package...',
        success: (item) =>
          existing ? `${item.name} was updated.` : `${item.name} was added.`,
        error: (error) =>
          error instanceof ApiError && error.status === 409
            ? 'A package with this name already exists.'
            : 'Could not save this package. Please try again.',
      })

      try {
        await pending
      } catch {
        return
      }
      await navigate({ to: '/packages' })
    },
  })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold leading-tight tracking-tight">
          {existing ? 'Edit Package' : 'Add Package'}
        </h1>
        <p className="text-muted-foreground">
          The price covers everything listed here, including thobe designs.
          Urgent orders are charged extra.
        </p>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          void form.handleSubmit()
        }}
        className="max-w-xl space-y-6"
      >
        <div className="space-y-4 rounded-xl border border-border/60 bg-card p-5">
          <TextField form={form} name="name" label="Name" />
          <NumberField
            form={form}
            name="price"
            label="Price incl. VAT"
            unit={CURRENCY}
            step="any"
          />
          {existing && (
            <form.Field name="isActive">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor={field.name}>Status</FieldLabel>
                  <SegmentedOptions
                    id={field.name}
                    options={['Active', 'Inactive']}
                    value={field.state.value ? 'Active' : 'Inactive'}
                    onChange={(label) => field.handleChange(label === 'Active')}
                    columns={2}
                  />
                </Field>
              )}
            </form.Field>
          )}
        </div>

        <div className="space-y-4 rounded-xl border border-border/60 bg-card p-5">
          <h2 className="text-sm font-semibold">Thobes</h2>
          <NumberField form={form} name="thobeCount" label="Number of thobes" />
          <form.Field name="anyFabric">
            {(field) => (
              <Field>
                <FieldLabel htmlFor={field.name}>Fabrics included</FieldLabel>
                <SegmentedOptions
                  id={field.name}
                  options={['Price range', 'Any fabric']}
                  value={field.state.value ? 'Any fabric' : 'Price range'}
                  onChange={(label) =>
                    field.handleChange(label === 'Any fabric')
                  }
                  columns={2}
                />
              </Field>
            )}
          </form.Field>
          <form.Subscribe
            selector={(state) =>
              [
                state.values.anyFabric,
                state.values.minFabricPrice,
                state.values.maxFabricPrice,
              ] as const
            }
          >
            {([anyFabric, min, max]) => {
              if (anyFabric) {
                return (
                  <p className="text-xs text-muted-foreground">
                    Every shop fabric is covered by the package price, including
                    the most expensive one.
                  </p>
                )
              }
              const range = {
                minFabricPrice: min === '' ? null : min,
                maxFabricPrice: max === '' ? null : max,
              }
              const matching = materials.filter((material) =>
                fabricInRange(range, material.normalPrice),
              ).length
              return (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <NumberField
                      form={form}
                      name="minFabricPrice"
                      label="Fabric price from"
                      unit={CURRENCY}
                      step="any"
                    />
                    <NumberField
                      form={form}
                      name="maxFabricPrice"
                      label="Fabric price to"
                      unit={CURRENCY}
                      step="any"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Compared with each fabric’s normal price. Fill one or both.
                    {(min !== '' || max !== '') &&
                      ` ${matching} of ${materials.length} fabrics qualify.`}
                  </p>
                </>
              )
            }}
          </form.Subscribe>
        </div>

        <div className="space-y-4 rounded-xl border border-border/60 bg-card p-5">
          <h2 className="text-sm font-semibold">Products</h2>
          <form.Field name="products" mode="array">
            {(productsField) => (
              <div className="space-y-3">
                {productsField.state.value.map((line, index) => (
                  <div
                    key={line.key}
                    className="grid grid-cols-[minmax(0,1fr)_6rem_auto] items-end gap-3"
                  >
                    {line.kind === 'family' ? (
                      <form.Field name={`products[${index}].familyId`}>
                        {(field) => (
                          <Field
                            data-invalid={field.state.meta.errors.length > 0}
                          >
                            <FieldLabel htmlFor={field.name}>
                              Any size of
                            </FieldLabel>
                            <AsyncCombobox<ProductFamily>
                              id={field.name}
                              endpoint="/product-families"
                              queryKey="package-product-family"
                              searchField="name"
                              toOption={(family) => ({
                                value: family.id,
                                label: family.name,
                              })}
                              getValueLabel={(id) =>
                                existing?.products.find(
                                  (item) => item.familyId === id,
                                )?.name ?? null
                              }
                              value={field.state.value || null}
                              onValueChange={(id) =>
                                field.handleChange(id ?? '')
                              }
                              placeholder="Search product family..."
                              emptyMessage="No families found."
                            />
                            <FieldError errors={field.state.meta.errors} />
                          </Field>
                        )}
                      </form.Field>
                    ) : (
                      <form.Field name={`products[${index}].productId`}>
                        {(field) => (
                          <Field
                            data-invalid={field.state.meta.errors.length > 0}
                          >
                            <FieldLabel htmlFor={field.name}>
                              Product
                            </FieldLabel>
                            <AsyncCombobox<Product>
                              id={field.name}
                              endpoint="/products"
                              queryKey="package-product"
                              searchField="name"
                              toOption={(product) => ({
                                value: product.id,
                                label: productOptionLabel(product),
                              })}
                              getValueLabel={(id) =>
                                existing?.products.find(
                                  (item) => item.productId === id,
                                )?.name ?? null
                              }
                              value={field.state.value || null}
                              onValueChange={(id) =>
                                field.handleChange(id ?? '')
                              }
                              placeholder="Search product by name..."
                              emptyMessage="No products found."
                            />
                            <FieldError errors={field.state.meta.errors} />
                          </Field>
                        )}
                      </form.Field>
                    )}
                    <NumberField
                      form={form}
                      name={`products[${index}].quantity`}
                      label="Qty"
                      step="any"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove product ${index + 1}`}
                      onClick={() => productsField.removeValue(index)}
                    >
                      <XIcon className="size-4" />
                    </Button>
                  </div>
                ))}
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    className="w-full border-dashed"
                    onClick={() =>
                      productsField.pushValue(createEmptyPackageProduct())
                    }
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                    Add a Product
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    className="w-full border-dashed"
                    onClick={() =>
                      productsField.pushValue(
                        createEmptyPackageProduct('family'),
                      )
                    }
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                    Add Any Size of a Product
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  &ldquo;Any size&rdquo; lets staff pick the size, per piece,
                  when the package is sold.
                </p>
              </div>
            )}
          </form.Field>
        </div>

        <form.Subscribe
          selector={(state) =>
            [state.submissionAttempts, state.isValid] as const
          }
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

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate({ to: '/packages' })}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            Save
          </Button>
        </div>
      </form>
    </div>
  )
}
