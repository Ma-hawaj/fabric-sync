import { useForm } from '@tanstack/react-form'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeftIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'
import {
  MeasurementFields,
  measurementFromSnapshot,
} from './components/measurement-fields'
import { useAddMeasurement } from './hooks/use-add-measurement'
import { useCustomer } from './hooks/use-customer'
import { measurementRecordSchema } from './lib/customer-schema'
import type { Customer } from './types/customers'

/**
 * Update a customer's measurements. The form starts from a recorded visit
 * (`fromId`, else the current one) and saves a new visit dated today; the
 * visit it started from is left exactly as it was.
 */
export function MeasurementFormPage({
  customerId,
  fromId,
}: {
  customerId: string
  fromId?: string
}) {
  const { data: customer, isLoading, isError } = useCustomer(customerId)

  if (isLoading) {
    return (
      <div className="text-center text-sm text-muted-foreground">
        Loading customer...
      </div>
    )
  }

  if (isError || !customer) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center text-sm text-destructive">
        Could not load this customer.
      </div>
    )
  }

  // Keyed so the defaults are rebuilt if the customer itself changes.
  return (
    <MeasurementForm key={customer.id} customer={customer} fromId={fromId} />
  )
}

function MeasurementForm({
  customer,
  fromId,
}: {
  customer: Customer
  fromId?: string
}) {
  const navigate = useNavigate()
  const addMeasurement = useAddMeasurement(customer.id)
  const startFrom =
    customer.measurements.find((m) => m.id === fromId) ??
    (customer.measurements.length > 0 ? customer.measurements[0] : null)
  const toCustomerPage = () =>
    navigate({
      to: '/customers/$customerId',
      params: { customerId: customer.id },
    })

  const form = useForm({
    defaultValues: { measurement: measurementFromSnapshot(startFrom) },
    validators: { onSubmit: measurementRecordSchema },
    onSubmit: async ({ value }) => {
      const pending = addMeasurement.mutateAsync(value.measurement)
      toast.promise(pending, {
        loading: 'Saving measurements...',
        success: (saved) => `New measurement record saved for ${saved.name}.`,
        // The form checks type and fit itself, so a 400 here is the server
        // refusing a copy of the latest record.
        error: (error) =>
          error instanceof ApiError && error.status === 400
            ? 'These match the current measurements. Change at least one value.'
            : 'Could not save these measurements. Please try again.',
      })

      try {
        await pending
      } catch {
        return
      }
      await toCustomerPage()
    },
  })

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/customers/$customerId"
          params={{ customerId: customer.id }}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="h-4 w-4" />
          {customer.name}
        </Link>
      </div>

      <div>
        <h1 className="text-2xl font-semibold leading-tight tracking-tight">
          {customer.measurements.length > 0
            ? 'Update Measurements'
            : 'Add Measurements'}
        </h1>
        <p className="text-muted-foreground">
          <span className="font-mono">C-{customer.customerNumber}</span>
          {' · '}
          {customer.name}. Saving records a new visit dated today; earlier
          records stay as they were, so orders already cut keep their
          measurements.
        </p>
      </div>

      <form
        className="space-y-6"
        onSubmit={(event) => {
          event.preventDefault()
          void form.handleSubmit()
        }}
      >
        <div className="rounded-xl border border-border/60 bg-card p-5">
          <MeasurementFields
            form={form}
            basePath="measurement"
            history={customer.measurements}
          />
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={toCustomerPage}>
            Cancel
          </Button>
          <Button type="submit" disabled={addMeasurement.isPending}>
            Save measurements
          </Button>
        </div>
      </form>
    </div>
  )
}
