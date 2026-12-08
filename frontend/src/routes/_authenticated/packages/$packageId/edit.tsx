import { createFileRoute } from '@tanstack/react-router'
import { PackageFormPage } from '@/features/packages/package-form'

export const Route = createFileRoute(
  '/_authenticated/packages/$packageId/edit',
)({
  staticData: { title: 'Edit' },
  component: EditPackageRoute,
})

function EditPackageRoute() {
  const { packageId } = Route.useParams()
  return <PackageFormPage packageId={packageId} />
}
