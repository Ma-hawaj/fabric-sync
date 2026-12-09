import { useMemo, useState } from 'react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { NumberField } from '@/components/form/fields'
import {
  productOptionLabel,
  productStockAt,
} from '@/features/products/types/product'
import type { Product } from '@/features/products/types/product'
import type { PickerFilter } from '@/lib/async-combobox'
import { CURRENCY } from '@/lib/currency'
import { GrossVatHint } from './gross-vat-hint'
import { InvoiceLineItem } from './invoice-line-item'
import type { InvoiceFormApi } from '../../types/invoice-form'

// Products come off the shelf only while they are on sale and in stock at the
// location the sale draws from (anywhere, until one is chosen). A single search
// field (name) rather than name+SKU because the backend joins every filter —
// the search text and these — with one connector, so an OR of two search
// fields cannot be ANDed with them.
export function sellableProductFilters(
  branchId: string,
): readonly PickerFilter[] {
  return [
    { id: 'isActive', value: true, variant: 'boolean', operator: 'eq' },
    branchId
      ? {
          id: 'inStockAt',
          value: branchId,
          variant: 'multiSelect',
          operator: 'inArray',
        }
      : { id: 'inStockAt', value: '', variant: 'text', operator: 'isNotEmpty' },
  ]
}

interface ProductBlockProps {
  form: InvoiceFormApi
  lineIndex: number
  /** The picked row, so the summary can label this line. */
  onProductPicked: (product: Product | null) => void
  /** The row behind a stored id on an edit form, before anything is re-picked. */
  initialProductForId?: (id: string) => Product | null
  /** The label for a stored id whose row isn't loaded yet (edit forms). */
  productLabelForId?: (id: string) => string | null
  /** The location stock comes off, used to show what is actually available. */
  branchId: string
  branchName: string
  onRemove: () => void
}

export function ProductBlock({
  form,
  lineIndex,
  onProductPicked,
  initialProductForId,
  productLabelForId,
  branchId,
  branchName,
  onRemove,
}: ProductBlockProps) {
  const base = `products[${lineIndex}]`
  // The row behind the stored `productId`, remembered from the picker, so both
  // the availability hint and the price prefill have the full product without
  // having downloaded the whole catalog. On an edit form it starts seeded
  // from the loaded invoice.
  const storedProductId = (
    form.state.values as unknown as {
      products?: { productId?: string }[]
    }
  ).products?.[lineIndex]?.productId
  const [picked, setPicked] = useState<Product | null>(() =>
    storedProductId ? (initialProductForId?.(storedProductId) ?? null) : null,
  )
  const filters = useMemo(() => sellableProductFilters(branchId), [branchId])

  return (
    <InvoiceLineItem kind="product" lineIndex={lineIndex} onRemove={onRemove}>
      <div className="grid min-w-0 grid-cols-2 items-start gap-3 @2xl/invoice-line:grid-cols-[minmax(0,1fr)_6rem_12rem]">
        <form.Field name={`${base}.productId` as never}>
          {(field: any) => {
            const available = picked ? productStockAt(picked, branchId) : null

            return (
              <Field
                data-invalid={field.state.meta.errors.length > 0}
                className="col-span-2 min-w-0 @2xl/invoice-line:col-span-1"
              >
                <FieldLabel htmlFor={field.name}>Product</FieldLabel>
                <AsyncCombobox<Product>
                  id={field.name}
                  endpoint="/products"
                  queryKey="invoice-product"
                  searchField="name"
                  filters={filters}
                  toOption={(product) => ({
                    value: product.id,
                    label: productOptionLabel(product),
                  })}
                  getValueLabel={productLabelForId}
                  value={field.state.value || null}
                  onValueChange={(id) => field.handleChange(id ?? '')}
                  onSelectRow={(product) => {
                    setPicked(product)
                    onProductPicked(product)
                    // Prefill the price from the catalog; staff can still
                    // override it on the line.
                    form.setFieldValue(
                      `${base}.unitPrice` as never,
                      (product?.unitPrice ?? '') as never,
                    )
                  }}
                  placeholder="Search product by name..."
                  emptyMessage={
                    branchId
                      ? `No products in stock at ${branchName}.`
                      : 'No products in stock.'
                  }
                />
                {picked && branchId && (
                  <p className="text-xs text-muted-foreground">
                    Available: {available} at {branchName}
                  </p>
                )}
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )
          }}
        </form.Field>

        <div className="min-w-0">
          <NumberField form={form} name={`${base}.quantity`} label="Qty" />
        </div>

        <div className="min-w-0">
          <NumberField
            form={form}
            name={`${base}.unitPrice`}
            label={`Unit Price, incl. VAT (${CURRENCY})`}
          />
          {/* The unit price is gross — the hint splits the line's total into
            net and VAT so staff see both while pricing. */}
          <form.Subscribe
            selector={(state: any) => {
              const line = (
                state.values.products as
                  | { quantity?: number | ''; unitPrice?: number | '' }[]
                  | undefined
              )?.[lineIndex]
              const quantity =
                typeof line?.quantity === 'number' ? line.quantity : 0
              const unitPrice =
                typeof line?.unitPrice === 'number' ? line.unitPrice : 0
              return quantity > 0 && unitPrice > 0 ? quantity * unitPrice : ''
            }}
          >
            {(lineTotal: number | '') => <GrossVatHint gross={lineTotal} />}
          </form.Subscribe>
        </div>
      </div>
    </InvoiceLineItem>
  )
}
