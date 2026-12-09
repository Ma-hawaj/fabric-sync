import { useEffect, useRef } from 'react'
import { useForm } from '@tanstack/react-form'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { NumberField } from '@/components/form/fields'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import type { Location } from '@/features/locations/types/location'
import { ApiError } from '@/lib/api'
import { useSetReorderLevels } from '../hooks/use-set-reorder-levels'
import {
  DEFAULT_REORDER_LEVEL,
  changedReorderLevels,
  createReorderLevelsForm,
  reorderLevelsSchema,
} from '../lib/reorder-levels-schema'
import type { ItemLocationStock } from '../lib/reorder-levels-schema'
import type { ItemKind } from '../types/stock'

/** The item a reorder-levels dialog edits: a material colour or a product. */
export interface ReorderItem {
  kind: ItemKind
  id: string
  name: string
  unit?: string | null
  locations: (ItemLocationStock & { quantity: number })[]
}

interface ReorderLevelsDialogProps {
  item: ReorderItem | null
  onOpenChange: (open: boolean) => void
}

export function ReorderLevelsDialog({
  item,
  onOpenChange,
}: ReorderLevelsDialogProps) {
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(open) => !open && onOpenChange(false)}
    >
      <DialogContent>
        {item && (
          <>
            <DialogHeader>
              <DialogTitle>Reorder Levels</DialogTitle>
              <DialogDescription>{item.name}</DialogDescription>
            </DialogHeader>
            {/* Remounted per item so the rows start from its saved levels. */}
            <ReorderLevelsForm
              key={`${item.kind}:${item.id}`}
              item={item}
              onClose={() => onOpenChange(false)}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function ReorderLevelsForm({
  item,
  onClose,
}: {
  item: ReorderItem
  onClose: () => void
}) {
  // The form's rows are fixed when it mounts, so wait for the locations —
  // and don't mount it on a failed load, which would show no rows to fill.
  const { data: locations, isLoading, isError, refetch } = useAllLocations()
  if (isLoading)
    return <p className="text-sm text-muted-foreground">Loading locations…</p>
  if (isError)
    return (
      <div role="alert" className="space-y-3">
        <p className="text-sm text-destructive">
          Could not load the locations.
        </p>
        <Button type="button" variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    )
  return <LevelsForm item={item} locations={locations} onClose={onClose} />
}

function LevelsForm({
  item,
  locations,
  onClose,
}: {
  item: ReorderItem
  locations: Location[]
  onClose: () => void
}) {
  const setLevels = useSetReorderLevels()
  // A save still in flight when its dialog is closed and another item's is
  // opened must not close that new dialog when it finishes.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const quantities = Object.fromEntries(
    item.locations.map((stock) => [stock.locationId, stock.quantity]),
  )

  const form = useForm({
    defaultValues: createReorderLevelsForm(item.locations, locations),
    validators: { onSubmit: reorderLevelsSchema },
    onSubmit: async ({ value }) => {
      const pending = setLevels.mutateAsync({
        itemKind: item.kind,
        itemId: item.id,
        levels: changedReorderLevels(value),
      })
      toast.promise(pending, {
        loading: 'Saving reorder levels...',
        success: `Reorder levels saved for ${item.name}.`,
        error: (e) =>
          e instanceof ApiError ? e.message : 'Could not save reorder levels.',
      })
      try {
        await pending
      } catch {
        return
      }
      if (mounted.current) onClose()
    },
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void form.handleSubmit()
      }}
      className="space-y-4"
    >
      <p className="text-sm text-muted-foreground">
        An item is low at a location once its stock there is at or below the
        level. Stock arriving at a new location starts at{' '}
        {DEFAULT_REORDER_LEVEL}. Clear a level for none.
      </p>

      <form.Field name="levels">
        {(levelsField) => (
          <div className="space-y-3">
            {levelsField.state.value.map((row, index) => (
              <div key={row.locationId} className="flex items-end gap-3">
                <div className="flex-1 pb-1">
                  <div className="text-sm font-medium">{row.location}</div>
                  <div className="text-xs text-muted-foreground">
                    In stock: {quantities[row.locationId] ?? 0}{' '}
                    {item.unit ?? ''}
                  </div>
                </div>
                <div className="w-36">
                  <NumberField
                    form={form}
                    name={`levels[${index}].reorderLevel`}
                    label="Reorder at"
                    min={0}
                    inputMode="decimal"
                  />
                </div>
              </div>
            ))}
            {levelsField.state.meta.errors.length > 0 && (
              <p className="text-sm font-medium text-destructive">
                {levelsField.state.meta.errors
                  .map((error) =>
                    typeof error === 'string' ? error : error?.message,
                  )
                  .join(' ')}
              </p>
            )}
          </div>
        )}
      </form.Field>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={setLevels.isPending}>
          Save Levels
        </Button>
      </DialogFooter>
    </form>
  )
}
