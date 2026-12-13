import { createFileRoute } from '@tanstack/react-router'
import { ProductionDashboardPage } from '@/features/production/production-dashboard'

export const Route = createFileRoute('/_authenticated/production')({
  component: ProductionDashboardPage,
  staticData: { title: 'Production' },
})
