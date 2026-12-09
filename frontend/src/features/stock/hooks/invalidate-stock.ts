import type { QueryClient } from '@tanstack/react-query'

/** Every cached list a stock quantity or reorder level shows up in. */
const STOCK_KEYS = [
  'materials',
  'material-groups',
  'products',
  'stock-movements',
  'stocktake-sheet',
  'invoice-order-material',
  'orders',
]

export function invalidateStock(queryClient: QueryClient) {
  for (const key of STOCK_KEYS)
    void queryClient.invalidateQueries({ queryKey: [key] })
}
