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
  // Keyed by stocktake: the page keeps every count's saves for its whole
  // life, and a parameter-only navigation would otherwise carry one
  // stocktake's counts into another.
  return <StocktakeSheetPage key={stocktakeId} stocktakeId={stocktakeId} />
}
