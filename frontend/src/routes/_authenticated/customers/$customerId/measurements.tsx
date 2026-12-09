import { createFileRoute } from '@tanstack/react-router'
import { MeasurementFormPage } from '@/features/customers/measurement-form'

export const Route = createFileRoute(
  '/_authenticated/customers/$customerId/measurements',
)({
  staticData: { title: 'Update Measurements' },
  // `from` picks the recorded visit the form starts from; the customer page
  // passes the one on screen.
  validateSearch: (search: Record<string, unknown>): { from?: string } =>
    typeof search.from === 'string' ? { from: search.from } : {},
  component: MeasurementsRoute,
})

function MeasurementsRoute() {
  const { customerId } = Route.useParams()
  const { from } = Route.useSearch()
  return <MeasurementFormPage customerId={customerId} fromId={from} />
}
