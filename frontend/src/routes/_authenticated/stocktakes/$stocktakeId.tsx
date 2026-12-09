import { createFileRoute } from '@tanstack/react-router'
import { StocktakeSheetPage } from '@/features/stocktakes/stocktake-sheet'

export const Route = createFileRoute('/_authenticated/stocktakes/$stocktakeId')(
  {
    staticData: { title: 'Count' },
    component: StocktakeSheetRoute,
  },
)

function StocktakeSheetRoute() {
  const { stocktakeId } = Route.useParams()
  return <StocktakeSheetPage stocktakeId={stocktakeId} />
}
