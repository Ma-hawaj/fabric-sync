import { useStore } from '@tanstack/react-form'
import { PlusIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { Location } from '@/features/locations/types/location'
import { productStockAt } from '@/features/products/types/product'
import {
  fabricInRange,
  packageContents,
} from '@/features/packages/types/package'
import { CURRENCY } from '@/lib/currency'
import type { DesignDefaults } from '../../lib/design-slots'
import { useMaterials } from '../../hooks/use-materials'
import { useProductsStock } from '../../hooks/use-products-stock'
import {
  addPackageThobe,
  fillPackageLocations,
  isUntouched,
  movePackageThobe,
  replacePackageThobe,
} from '../../lib/invoice-packages'
import type { InvoiceFormApi } from '../../types/invoice-form'
import { useInvoiceWorkspace } from './invoice-workspace'
import { SoldFromField } from './sold-from-field'

interface PackageBlockProps {
  form: InvoiceFormApi
  packageIndex: number
  designDefaults?: DesignDefaults
  /** A customer block's display name, for choosing who a thobe is for. */
  customerName: (customerIndex: number) => string
  onLocationPicked: (location: Location) => void
  locationLabelForId: (id: string) => string | null
  onRemove: () => void
}

export function PackageBlock({
  form,
  packageIndex,
  designDefaults,
  customerName,
  onLocationPicked,
  locationLabelForId,
  onRemove,
}: PackageBlockProps) {
  const workspace = useInvoiceWorkspace()
  const item = useStore(form.store, (state) =>
    state.values.packages.at(packageIndex),
  )
  const customers = useStore(form.store, (state) => state.values.customers)
  const { data: materials } = useMaterials()
  const { data: stock } = useProductsStock(
    item
      ? [
          ...item.products.map((product) => product.productId),
          ...item.families.flatMap((family) =>
            family.variants.map((variant) => variant.productId),
          ),
        ]
      : [],
  )
  if (!item) return null

  const thobes = customers.flatMap((customer, customerIndex) =>
    customer.orders
      .filter((order) => order.packageKey === item.key)
      .map((order) => ({ order, customerIndex })),
  )
  const base = `packages[${packageIndex}]`
  const soldFrom = (name: string, itemName: string, productId: string) => {
    const product = stock?.get(productId) ?? null
    return (
      <SoldFromField
        form={form}
        name={name}
        itemName={itemName}
        product={product}
        held={!!item.originalPackageId}
        availableAt={(branchId) =>
          product ? productStockAt(product, branchId) : null
        }
        onLocationPicked={(location) => {
          onLocationPicked(location)
          const current = form.state.values.packages[packageIndex]
          form.setFieldValue(
            `packages[${packageIndex}]`,
            fillPackageLocations(current, location.id),
          )
        }}
        locationLabelForId={locationLabelForId}
      />
    )
  }
  const customerOptions = customers.map((_, index) => ({
    value: String(index),
    label: customerName(index),
  }))

  // Standalone orders that could take a package thobe's place. Those the
  // package can't cover are listed too, with why they can't be picked.
  const replacements = customers.flatMap((customer, customerIndex) =>
    customer.orders.flatMap((order, orderIndex) => {
      if (order.packageKey || isUntouched(order, designDefaults)) return []
      const fabric = materials.find((row) => row.id === order.materialId)
      const allowed =
        !order.materialId ||
        item.keptMaterialIds.includes(order.materialId) ||
        (!!fabric && fabricInRange(item, fabric.normalPrice))
      const problem =
        order.materialSource !== 'shop'
          ? 'not shop fabric'
          : allowed
            ? null
            : fabric
              ? 'fabric outside the price range'
              : 'fabric price not loaded'
      const label = [
        `Order ${orderIndex + 1}`,
        customers.length > 1 && customerName(customerIndex),
        fabric?.name,
        problem,
      ]
        .filter(Boolean)
        .join(' · ')
      return [{ value: order.key, label, disabled: problem !== null }]
    }),
  )

  return (
    <div
      role="group"
      aria-label={item.name}
      className="space-y-3 rounded-lg border border-border/60 p-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{item.name}</p>
          <p className="text-xs text-muted-foreground">
            {packageContents({
              ...item,
              products: [
                ...item.products,
                ...item.families.map((family) => ({ ...family })),
              ],
            })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-sm font-semibold tabular-nums">
            {CURRENCY} {item.price.toFixed(2)}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove ${item.name}`}
            onClick={onRemove}
          >
            <XIcon className="size-4" />
          </Button>
        </div>
      </div>

      {item.products.map((product, productIndex) => (
        <div key={product.productId} className="grid gap-2 sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <p className="text-sm font-medium">Product</p>
            <p className="text-sm">
              {product.quantity} × {product.name}
            </p>
          </div>
          {soldFrom(
            `${base}.products[${productIndex}].branchId`,
            product.name,
            product.productId,
          )}
        </div>
      ))}

      {item.families.map((family, familyIndex) => (
        <div key={family.familyId} className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            {family.name} — pick{' '}
            {family.picks.length === 1 ? 'the size' : 'a size for each piece'}
          </p>
          {family.picks.map((pick, pickIndex) => {
            const label =
              family.picks.length === 1
                ? family.name
                : `${family.name} ${pickIndex + 1}`
            const path = `${base}.families[${familyIndex}].picks[${pickIndex}]`
            return (
              <div key={pickIndex} className="grid gap-2 sm:grid-cols-2">
                <form.Field name={`${path}.productId` as never}>
                  {(field: any) => {
                    const options = family.variants.map((variant) => ({
                      value: variant.productId,
                      label: variant.name,
                    }))
                    return (
                      <Field data-invalid={field.state.meta.errors.length > 0}>
                        <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
                        <Select
                          items={options}
                          value={field.state.value || null}
                          onValueChange={(value) =>
                            field.handleChange((value as string | null) ?? '')
                          }
                        >
                          <SelectTrigger
                            id={field.name}
                            aria-label={label}
                            className="w-full"
                          >
                            <SelectValue placeholder={`Pick ${label}...`} />
                          </SelectTrigger>
                          <SelectContent>
                            {options.map((option) => (
                              <SelectItem
                                key={option.value}
                                value={option.value}
                              >
                                {option.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FieldError errors={field.state.meta.errors} />
                      </Field>
                    )
                  }}
                </form.Field>
                {soldFrom(`${path}.branchId`, label, pick.productId)}
              </div>
            )
          })}
          {family.variants.length === 0 && (
            <p className="text-xs text-destructive">
              {family.name} has no sizes on sale.
            </p>
          )}
        </div>
      ))}

      {(customers.length > 1 || replacements.length > 0) &&
        thobes.map(({ order, customerIndex }, index) => (
          <div
            key={order.key}
            className="flex flex-wrap items-center gap-3 text-sm"
          >
            <span className="shrink-0 text-muted-foreground">
              Thobe {index + 1} (order{' '}
              {customers[customerIndex].orders.indexOf(order) + 1})
              {customers.length > 1 && ' for'}
            </span>
            {customers.length > 1 && (
              <Select
                items={customerOptions}
                value={String(customerIndex)}
                onValueChange={(value) => {
                  form.setFieldValue(
                    'customers',
                    movePackageThobe(
                      form.state.values.customers,
                      order.key,
                      Number(value),
                      designDefaults,
                    ),
                  )
                  workspace?.setActiveOrderKey(order.key)
                }}
              >
                <SelectTrigger aria-label={`Thobe ${index + 1} customer`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {customerOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {replacements.length > 0 && (
              <Select
                items={replacements}
                value={null}
                onValueChange={(value: string | null) => {
                  if (!value) return
                  form.setFieldValue(
                    'customers',
                    replacePackageThobe(
                      form.state.values.customers,
                      order.key,
                      value,
                      designDefaults,
                    ),
                  )
                  workspace?.setActiveOrderKey(value)
                }}
              >
                <SelectTrigger
                  aria-label={`Replace thobe ${index + 1} with an order`}
                >
                  <SelectValue placeholder="Replace with order..." />
                </SelectTrigger>
                {/* Wider than its trigger, so the reasons aren't cut off. */}
                <SelectContent className="w-auto max-w-(--available-width)">
                  {replacements.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      disabled={option.disabled}
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        ))}

      {thobes.length < item.thobeCount && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full border-dashed"
          onClick={() => {
            const added = addPackageThobe(
              form.state.values.customers,
              item.key,
              designDefaults,
            )
            form.setFieldValue('customers', added.customers)
            workspace?.setActiveOrderKey(added.orderKey)
          }}
        >
          <PlusIcon className="size-3.5" />
          Add package thobe ({thobes.length} of {item.thobeCount})
        </Button>
      )}
      <form.Field name={`${base}.thobeCount` as never}>
        {(field: any) => (
          <div id={field.name} tabIndex={-1}>
            <FieldError errors={field.state.meta.errors} />
          </div>
        )}
      </form.Field>
    </div>
  )
}
