import { createFileRoute } from '@tanstack/react-router'
import { StocktakesPage } from '@/features/stocktakes/stocktakes'

export const Route = createFileRoute('/_authenticated/stocktakes/')({
  component: StocktakesPage,
})
