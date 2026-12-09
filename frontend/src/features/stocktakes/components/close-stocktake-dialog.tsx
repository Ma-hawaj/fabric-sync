import { useForm } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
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
import { TextareaField } from '@/components/form/fields'
import { ApiError } from '@/lib/api'
import { useCloseStocktake } from '../hooks/use-stocktake-mutations'
import type { CloseAction } from '../hooks/use-stocktake-mutations'
import { closeStocktakeSchema } from '../lib/stocktake-schema'
import type { Stocktake } from '../types/stocktake'

interface CloseStocktakeDialogProps {
  stocktake: Stocktake
  action: CloseAction | null
  onOpenChange: (open: boolean) => void
}

/** Confirm (apply the counts) or abandon (write nothing) an open stocktake. */
export function CloseStocktakeDialog({
  stocktake,
  action,
  onOpenChange,
}: CloseStocktakeDialogProps) {
  return (
    <Dialog open={action !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        {action && (
          <CloseStocktakeForm
            key={action}
            stocktake={stocktake}
            action={action}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

export function CloseStocktakeForm({
  stocktake,
  action,
  onClose,
}: {
  stocktake: Stocktake
  action: CloseAction
  onClose: () => void
}) {
  const close = useCloseStocktake(stocktake.id)
  const navigate = useNavigate()
  const confirming = action === 'confirm'
  const uncounted = stocktake.sheetItems - stocktake.countedItems

  const form = useForm({
    defaultValues: { note: stocktake.note ?? '' },
    validators: { onSubmit: closeStocktakeSchema },
    onSubmit: async ({ value }) => {
      const note = value.note.trim()
      const pending = close.mutateAsync({
        action,
        note: note === '' ? undefined : note,
      })
      toast.promise(pending, {
        loading: confirming ? 'Applying counts...' : 'Abandoning stocktake...',
        success: (closed) =>
          confirming
            ? `Stocktake confirmed: ${closed.adjustedLines ?? 0} item${closed.adjustedLines === 1 ? '' : 's'} adjusted.`
            : 'Stocktake abandoned. Stock was not changed.',
        error: (e) =>
          e instanceof ApiError && (e.status === 409 || e.status === 400)
            ? e.message
            : 'Could not close this stocktake. Please try again.',
      })
      try {
        await pending
      } catch {
        return
      }
      onClose()
      if (!confirming) await navigate({ to: '/stocktakes' })
    },
  })

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void form.handleSubmit()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {confirming ? 'Confirm stocktake' : 'Abandon stocktake'}
        </DialogTitle>
        <DialogDescription>{stocktake.location}</DialogDescription>
      </DialogHeader>
      {confirming ? (
        <div className="space-y-2 text-sm">
          <p>
            {stocktake.countedItems.toLocaleString()} counted item
            {stocktake.countedItems === 1 ? '' : 's'} will be applied as of when
            each was counted: sales, deliveries and transfers since then are
            kept, not overwritten.
          </p>
          {uncounted > 0 && (
            <p className="text-muted-foreground">
              {uncounted.toLocaleString()} item
              {uncounted === 1 ? ' was' : 's were'} not counted and will be left
              as they are.
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm">
          The counts are kept for the record, but no stock is changed. The
          location can then start a new stocktake.
        </p>
      )}
      <TextareaField form={form} name="note" label="Note" />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <Button
              type="submit"
              variant={confirming ? 'default' : 'destructive'}
              disabled={submitting}
            >
              {confirming ? 'Apply counts' : 'Abandon'}
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  )
}
