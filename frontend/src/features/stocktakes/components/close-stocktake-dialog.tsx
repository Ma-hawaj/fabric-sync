import { useForm } from '@tanstack/react-form'
import { useIsMutating, useQueryClient } from '@tanstack/react-query'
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
import {
  countMutationKey,
  useCloseStocktake,
} from '../hooks/use-stocktake-mutations'
import { useStocktakePreview } from '../hooks/use-stocktakes'
import type { CloseAction } from '../hooks/use-stocktake-mutations'
import { closeStocktakeSchema } from '../lib/stocktake-schema'
import { formatChange } from '@/features/stock/lib/stock-history'
import type { Stocktake, StocktakePreview } from '../types/stocktake'

interface CloseStocktakeDialogProps {
  stocktake: Stocktake
  action: CloseAction | null
  onOpenChange: (open: boolean) => void
  onReviewMoved?: () => void
}

/** Confirm (apply the counts) or abandon (write nothing) an open stocktake. */
export function CloseStocktakeDialog({
  stocktake,
  action,
  onOpenChange,
  onReviewMoved,
}: CloseStocktakeDialogProps) {
  return (
    <Dialog open={action !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        {action && (
          <CloseStocktakeForm
            key={action}
            stocktake={stocktake}
            action={action}
            onReviewMoved={onReviewMoved}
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
  onReviewMoved,
}: {
  stocktake: Stocktake
  action: CloseAction
  onClose: () => void
  /** Narrows the sheet to the items that moved since they were counted. */
  onReviewMoved?: () => void
}) {
  const close = useCloseStocktake(stocktake.id)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirming = action === 'confirm'
  // Checked fresh each time the dialog opens: staff confirm knowing what will
  // change, including stock that moved after it was counted.
  const preview = useStocktakePreview(stocktake.id, confirming)
  // Only the answer to this opening counts: a cached one from an earlier
  // opening may be out of date, so confirm waits for the fresh one, and a
  // failed refresh blocks it too.
  // A count can still be saving after staff leave the sheet for the list, and
  // confirming first would leave it out. Saving one refetches the preview.
  const countSaves = { mutationKey: countMutationKey(stocktake.id) }
  const checking = useIsMutating(countSaves) > 0 || preview.isFetching
  const current = checking || preview.isError ? undefined : preview.data
  // From the fresh answer too: a count may have saved since the page loaded.
  const uncounted = current ? stocktake.sheetItems - current.countedItems : 0
  const blocked =
    confirming &&
    (!current || current.belowZeroItems > 0 || current.tooLargeItems > 0)

  const form = useForm({
    defaultValues: { note: stocktake.note ?? '' },
    validators: { onSubmit: closeStocktakeSchema },
    onSubmit: async ({ value }) => {
      if (confirming && queryClient.isMutating(countSaves) > 0) return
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
        <div className="space-y-3 text-sm">
          <ConfirmSummary
            preview={current}
            isLoading={checking}
            isError={preview.isError}
            onRetry={() => void preview.refetch()}
            onReviewMoved={
              onReviewMoved &&
              (() => {
                onReviewMoved()
                onClose()
              })
            }
          />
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
              disabled={submitting || blocked}
            >
              {confirming ? applyLabel(current) : 'Abandon'}
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  )
}

function plural(count: number, one: string, many: string) {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

export function applyLabel(preview: StocktakePreview | undefined) {
  if (!preview) return 'Apply counts'
  if (preview.changingItems === 0) return 'Confirm, no changes'
  return `Apply ${plural(preview.changingItems, 'change', 'changes')}`
}

/**
 * What confirming will do, read from the server when the dialog opens:
 * how many items change, which counts are adjusted for stock that moved
 * after they were taken, and anything that has to be recounted first.
 */
export function ConfirmSummary({
  preview,
  isLoading,
  isError,
  onRetry,
  onReviewMoved,
}: {
  preview: StocktakePreview | undefined
  isLoading: boolean
  isError: boolean
  onRetry: () => void
  onReviewMoved?: () => void
}) {
  if (isLoading)
    return <p className="text-muted-foreground">Checking what will change…</p>
  if (isError || !preview)
    return (
      <div role="alert" className="flex items-center justify-between gap-3">
        <span className="text-destructive">
          Could not check what confirming will change.
        </span>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </div>
    )
  const recount = preview.belowZeroItems + preview.tooLargeItems
  const changes = [
    preview.materialChange !== 0 &&
      `${formatChange(preview.materialChange)} fabric`,
    preview.productChange !== 0 &&
      `${formatChange(preview.productChange)} products`,
  ].filter(Boolean)
  return (
    <>
      <p>
        {preview.changingItems === 0
          ? 'Every count matches: confirming changes no stock.'
          : `${plural(preview.changingItems, 'item', 'items')} will change stock`}
        {changes.length > 0 && ` (${changes.join(', ')})`}
        {preview.changingItems > 0 && '.'}
      </p>
      {preview.movedItems > 0 && (
        <div
          role="status"
          className="space-y-1.5 rounded-md border border-warning/40 bg-warning/10 px-3 py-2"
        >
          <p>
            <span className="font-medium">
              {plural(preview.movedItems, 'counted item', 'counted items')}
            </span>{' '}
            had stock sold, received or moved after{' '}
            {preview.movedItems === 1 ? 'it was' : 'they were'} counted.{' '}
            {preview.movedItems === 1 ? 'It' : 'They'} will be set to the count
            plus those movements, not to the count itself.
          </p>
          {onReviewMoved && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onReviewMoved}
            >
              Review {preview.movedItems === 1 ? 'it' : 'them'}
            </Button>
          )}
        </div>
      )}
      {recount > 0 && (
        <div role="alert" className="space-y-1 text-destructive">
          <p>
            {plural(recount, 'item needs', 'items need')} recounting first: more
            was taken out after {recount === 1 ? 'it was' : 'they were'} counted
            than the count found (or the result is too large to store).
          </p>
          {preview.recountItems.length > 0 && (
            <p className="font-medium">
              {preview.recountItems.join(', ')}
              {recount > preview.recountItems.length &&
                ` and ${(recount - preview.recountItems.length).toLocaleString()} more`}
            </p>
          )}
        </div>
      )}
    </>
  )
}
