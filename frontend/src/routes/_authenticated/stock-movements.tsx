import { createFileRoute } from '@tanstack/react-router'
import { StockMovementsPage } from '@/features/stock/stock-movements'

export const Route = createFileRoute('/_authenticated/stock-movements')({
  staticData: { title: 'Stock History' },
  component: StockMovementsPage,
})
