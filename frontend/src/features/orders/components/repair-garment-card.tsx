import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { CURRENCY } from '@/lib/currency'
import { useOrder } from '../hooks/use-order'
import type { OrderDetail } from '../types/orders'

/** What staff have entered for one garment of the repair visit. */
export interface GarmentDraft {
  reason: string
  charge: string
  notes: string
}

export const EMPTY_GARMENT: GarmentDraft = {
  reason: '',
  charge: '',
  notes: '',
}

interface GarmentCardProps {
  /** Loaded order; `undefined` while its detail is still being fetched. */
  order: OrderDetail | undefined
  /** Set when the order's details could not be loaded. */
  loadError?: { retry: () => void }
  title: string
  draft: GarmentDraft
  onChange: (patch: Partial<GarmentDraft>) => void
  onRemove?: () => void
  /** The remove button's label; the first garment is "changed", not removed. */
  removeLabel?: string
  disabled?: boolean
}

/** One garment's repair details — identical for every garment in the visit. */
export function RepairGarmentCard({
  order,
  loadError,
  title,
  draft,
  onChange,
  onRemove,
  removeLabel = 'Remove',
  disabled,
}: GarmentCardProps) {
  const id = (name: string) => `repair-${order?.id ?? title}-${name}`

  return (
    <div className="space-y-3 rounded-xl border p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{title}</p>
        {onRemove && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRemove}
            disabled={disabled}
          >
            {removeLabel}
          </Button>
        )}
      </div>
      {!order && loadError ? (
        <div role="alert" className="space-y-2 text-sm text-destructive">
          <p>Could not load this order. Remove it or try again.</p>
          <Button type="button" variant="outline" onClick={loadError.retry}>
            Retry
          </Button>
        </div>
      ) : !order ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading order details...
        </p>
      ) : (
        <>
          <div className="space-y-1">
            <Label htmlFor={id('reason')}>Reason</Label>
            <Input
              id={id('reason')}
              value={draft.reason}
              onChange={(e) => onChange({ reason: e.target.value })}
              placeholder="What needs putting right?"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={id('charge')}>Charge ({CURRENCY})</Label>
            <Input
              id={id('charge')}
              type="number"
              min="0"
              step="0.01"
              value={draft.charge}
              onChange={(e) => onChange({ charge: e.target.value })}
              placeholder="0.00"
            />
            <p className="text-xs text-muted-foreground">
              VAT included. Leave at zero for free rework; the customer still
              gets an invoice.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor={id('notes')}>Notes</Label>
            <Textarea
              id={id('notes')}
              value={draft.notes}
              onChange={(e) => onChange({ notes: e.target.value })}
              placeholder="Optional"
            />
          </div>
        </>
      )}
    </div>
  )
}

/** A garment added to the visit: fetches its own order detail. */
export function ExtraGarmentCard(
  props: Omit<GarmentCardProps, 'order'> & { orderId: string },
) {
  const { data, isError, refetch } = useOrder(props.orderId)
  return (
    <RepairGarmentCard
      {...props}
      order={data}
      loadError={isError ? { retry: () => void refetch() } : undefined}
    />
  )
}
