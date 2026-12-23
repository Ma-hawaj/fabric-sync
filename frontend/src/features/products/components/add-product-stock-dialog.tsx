import * as React from 'react'
import { useForm } from '@tanstack/react-form'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ApiError } from '@/lib/api'
import { StockEntryRow } from '@/features/inventory/components/stock-entry-row'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { useAddProductStock } from '../hooks/use-add-stock'
import { stockEntriesPayload } from '../lib/product-payload'
import { productStockSchema } from '../lib/product-schema'
import { createEmptyProductStockEntry } from '../types/product-form'
import type { Product } from '../types/product'

export function AddProductStockDialog({
  product,
  onOpenChange,
}: {
  product: Product | null
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog
      open={product !== null}
      onOpenChange={(open) => !open && onOpenChange(false)}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        {product && (
          <>
            <DialogHeader>
              <DialogTitle>Add Stock</DialogTitle>
              <DialogDescription>
                Quantities entered here are added to what{' '}
                {product.sku
                  ? `${product.name} (${product.sku})`
                  : product.name}{' '}
                already has at each location.
              </DialogDescription>
            </DialogHeader>
            <AddProductStockForm
              key={product.id}
              product={product}
              onClose={() => onOpenChange(false)}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function AddProductStockForm({
  product,
  onClose,
}: {
  product: Product
  onClose: () => void
}) {
  const addStock = useAddProductStock()
  const form = useForm({
    defaultValues: { entries: [createEmptyProductStockEntry()] },
    validators: { onSubmit: productStockSchema },
    onSubmit: async ({ value }) => {
      const pending = addStock.mutateAsync({
        productId: product.id,
        entries: stockEntriesPayload(value.entries),
      })
      toast.promise(pending, {
        loading: 'Adding stock...',
        success: `Stock added to ${product.name}.`,
        error: (error) =>
          error instanceof ApiError && error.status === 400
            ? error.message
            : 'Could not save this stock. Please try again.',
      })
      try {
        await pending
      } catch {
        return
      }
      onClose()
    },
  })

  // Pre-fills only the first row, and only while it is empty, so a default
  // that loads late never overwrites a choice already made.
  const stockDefault = useApplicableDefaultLocation('stock')
  React.useEffect(() => {
    if (stockDefault && form.state.values.entries[0]?.locationId === '') {
      form.setFieldValue('entries[0].locationId', stockDefault.id)
    }
  }, [stockDefault, form])

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
      className="space-y-4"
    >
      <form.Field name="entries">
        {(entriesField) => (
          <div className="space-y-3">
            {entriesField.state.value.map((entry, index) => (
              <StockEntryRow
                key={entry.key}
                form={form as never}
                entryIndex={index}
                removable={entriesField.state.value.length > 1}
                onRemove={() => entriesField.removeValue(index)}
              />
            ))}
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() =>
                entriesField.pushValue(createEmptyProductStockEntry())
              }
              className="w-full border-dashed"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add Another Location
            </Button>
          </div>
        )}
      </form.Field>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={addStock.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
