import { createFileRoute } from '@tanstack/react-router'
import { CustomerDetailPage } from '@/features/customers/customer-detail'

export const Route = createFileRoute('/_authenticated/customers/$customerId/')({
  staticData: { title: 'Customer Details' },
  component: CustomerDetailRoute,
})

function CustomerDetailRoute() {
  const { customerId } = Route.useParams()
  return <CustomerDetailPage customerId={customerId} />
}
