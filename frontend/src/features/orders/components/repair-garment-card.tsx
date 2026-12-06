import * as React from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import {
  MeasurementFields,
  measurementFromSnapshot,
} from '@/features/customers/components/measurement-fields'
import { SegmentedOptions } from '@/components/form/segmented-options'
import type { MeasurementDraft } from '@/features/customers/types/measurement-form'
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
  updateMeasurement: boolean
  measurement: MeasurementDraft | null
  measurementError: string
}

export const EMPTY_GARMENT: GarmentDraft = {
  reason: '',
  charge: '',
  notes: '',
  updateMeasurement: false,
  measurement: null,
  measurementError: '',
}

interface GarmentCardProps {
  /** Loaded order; `undefined` while its detail is still being fetched. */
  order: OrderDetail | undefined
  title: string
  draft: GarmentDraft
  onChange: (patch: Partial<GarmentDraft>) => void
  onRemove?: () => void
  disabled?: boolean
}

/** One garment's repair details — identical for every garment in the visit. */
export function RepairGarmentCard({
  order,
  title,
  draft,
  onChange,
  onRemove,
  disabled,
}: GarmentCardProps) {
  const form = useForm({
    defaultValues: {
      measurement: measurementFromSnapshot(order?.measurement ?? null),
    },
  })
  const resetForm = form.reset
  React.useEffect(() => {
    resetForm({
      measurement: measurementFromSnapshot(order?.measurement ?? null),
    })
  }, [order?.id, order?.measurement, resetForm])
  const measurement = useStore(form.store, (s) => s.values.measurement)
  React.useEffect(() => {
    onChange({ measurement })
    // onChange is a fresh closure each render; only the values matter.
  }, [measurement])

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
            Remove
          </Button>
        )}
      </div>
      {!order ? (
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
          <div className="space-y-3 rounded-lg border p-3">
            <Label>Update measurements for this repair?</Label>
            <SegmentedOptions
              ariaLabel="Update measurements for this repair?"
              options={['No changes', 'Update measurements']}
              value={
                draft.updateMeasurement ? 'Update measurements' : 'No changes'
              }
              onChange={(value) =>
                onChange({ updateMeasurement: value === 'Update measurements' })
              }
              columns={2}
            />
            {draft.updateMeasurement && (
              <>
                <p className="text-sm text-muted-foreground">
                  Start from this garment’s measurements and change what needs
                  correcting. These measurements will be saved for future
                  orders.
                </p>
                <MeasurementFields
                  form={form}
                  basePath="measurement"
                  history={[order.measurement]}
                />
                {draft.measurementError && (
                  <p role="alert" className="text-sm text-destructive">
                    {draft.measurementError}
                  </p>
                )}
              </>
            )}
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
  const { data } = useOrder(props.orderId)
  return <RepairGarmentCard {...props} order={data} />
}
