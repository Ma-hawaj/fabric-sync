import { createFileRoute } from '@tanstack/react-router'
import { ProductFormPage } from '@/features/products/product-form'

export const Route = createFileRoute('/_authenticated/products/new')({
  staticData: { title: 'New' },
  // `familyId` prefills the family: the Products page's Add Size action.
  validateSearch: (search: Record<string, unknown>): { familyId?: string } =>
    typeof search.familyId === 'string' && search.familyId
      ? { familyId: search.familyId }
      : {},
  component: NewProductPage,
})

function NewProductPage() {
  const { familyId } = Route.useSearch()
  return <ProductFormPage familyId={familyId} />
}
