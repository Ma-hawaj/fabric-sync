import { createFileRoute } from '@tanstack/react-router'
import { PackageFormPage } from '@/features/packages/package-form'

export const Route = createFileRoute('/_authenticated/packages/new')({
  staticData: { title: 'New' },
  component: PackageFormPage,
})
