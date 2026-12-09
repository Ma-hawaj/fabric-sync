import { createFileRoute } from '@tanstack/react-router'
import { StocktakePage } from '@/features/stock/stocktake'

export const Route = createFileRoute('/_authenticated/stocktake')({
  staticData: { title: 'Stocktake' },
  component: StocktakePage,
})
