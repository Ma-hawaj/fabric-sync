import { useStore } from '@tanstack/react-form'
import { PlusIcon, XIcon } from 'lucide-react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { STOCK_FILTERS } from '@/features/locations/lib/location-filters'
import type { Location } from '@/features/locations/types/location'
import { packageContents } from '@/features/packages/types/package'
import { CURRENCY } from '@/lib/currency'
import type { DesignDefaults } from '../../lib/design-slots'
import { addPackageThobe, movePackageThobe } from '../../lib/invoice-packages'
import type { InvoiceFormApi } from '../../types/invoice-form'
import { useInvoiceWorkspace } from './invoice-workspace'

interface PackageBlockProps {
  form: InvoiceFormApi
  packageIndex: number
  designDefaults?: DesignDefaults
  /** A customer block's display name, for choosing who a thobe is for. */
  customerName: (customerIndex: number) => string
  locationLabelForId?: (id: string) => string | null
  onRemove: () => void
}

export function PackageBlock({
  form,
  packageIndex,
  designDefaults,
  customerName,
  locationLabelForId,
  onRemove,
}: PackageBlockProps) {
  const workspace = useInvoiceWorkspace()
  const item = useStore(form.store, (state) =>
    state.values.packages.at(packageIndex),
  )
  const customers = useStore(form.store, (state) => state.values.customers)
  if (!item) return null

  const thobes = customers.flatMap((customer, customerIndex) =>
    customer.orders
      .filter((order) => order.packageKey === item.key)
      .map((order) => ({ order, customerIndex })),
  )
  const base = `packages[${packageIndex}]`
  const customerOptions = customers.map((_, index) => ({
    value: String(index),
    label: customerName(index),
  }))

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
            {packageContents(item)}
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

      {item.products.length > 0 && (
        <form.Field name={`${base}.branchId` as never}>
          {(field: any) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor={field.name}>Products sold from</FieldLabel>
              <AsyncCombobox<Location>
                id={field.name}
                endpoint="/locations"
                queryKey="invoice-package-stock"
                searchField="name"
                filters={STOCK_FILTERS}
                toOption={(location) => ({
                  value: location.id,
                  label: location.name,
                })}
                getValueLabel={locationLabelForId}
                value={field.state.value || null}
                onValueChange={(value) => field.handleChange(value ?? '')}
                placeholder="Search location..."
                emptyMessage="No locations found."
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>
      )}

      {customers.length > 1 &&
        thobes.map(({ order, customerIndex }, index) => (
          <div key={order.key} className="flex items-center gap-3 text-sm">
            <span className="shrink-0 text-muted-foreground">
              Thobe {index + 1} for
            </span>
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
