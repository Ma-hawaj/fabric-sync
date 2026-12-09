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
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { TextareaField } from '@/components/form/fields'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import { stockLocations } from '@/features/locations/lib/location-filters'
import { ApiError } from '@/lib/api'
import { useStartStocktake } from '../hooks/use-stocktake-mutations'
import {
  createEmptyStartStocktakeForm,
  startStocktakeSchema,
} from '../lib/stocktake-schema'

interface StartStocktakeDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function StartStocktakeDialog({
  open,
  onOpenChange,
}: StartStocktakeDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Start stocktake</DialogTitle>
          <DialogDescription>
            Counts are saved as you go, so the count can run over several days
            and be shared between staff.
          </DialogDescription>
        </DialogHeader>
        {open && <StartStocktakeForm onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

export function StartStocktakeForm({ onClose }: { onClose: () => void }) {
  const { data: locations } = useAllLocations()
  const options = stockLocations(locations).map((location) => ({
    value: location.id,
    label: location.name,
  }))
  const start = useStartStocktake()
  const navigate = useNavigate()

  const form = useForm({
    defaultValues: createEmptyStartStocktakeForm(),
    validators: { onSubmit: startStocktakeSchema },
    onSubmit: async ({ value }) => {
      const note = value.note.trim()
      const pending = start.mutateAsync({
        locationId: value.locationId,
        note: note === '' ? undefined : note,
      })
      toast.promise(pending, {
        loading: 'Starting stocktake...',
        success: (stocktake) => `Stocktake started at ${stocktake.location}.`,
        error: (e) =>
          e instanceof ApiError && (e.status === 409 || e.status === 400)
            ? e.message
            : 'Could not start the stocktake. Please try again.',
      })
      let stocktake
      try {
        stocktake = await pending
      } catch {
        return
      }
      onClose()
      await navigate({
        to: '/stocktakes/$stocktakeId',
        params: { stocktakeId: stocktake.id },
      })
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
      <form.Field name="locationId">
        {(field) => (
          <Field data-invalid={field.state.meta.errors.length > 0}>
            <FieldLabel htmlFor={field.name}>Location</FieldLabel>
            <Select
              items={options}
              value={field.state.value}
              onValueChange={(value) => field.handleChange(value ?? '')}
            >
              <SelectTrigger id={field.name} className="w-full">
                <SelectValue placeholder="Pick a stock location..." />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError errors={field.state.meta.errors} />
          </Field>
        )}
      </form.Field>
      <TextareaField form={form} name="note" label="Note" />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <Button type="submit" disabled={submitting}>
              Start counting
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  )
}
