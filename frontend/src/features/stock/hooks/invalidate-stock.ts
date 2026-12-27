import type { QueryClient } from '@tanstack/react-query'

/** Every cached list a stock quantity or reorder level shows up in. */
const STOCK_KEYS = [
  'materials',
  'material-groups',
  'products',
  // The invoice form's product picker: each row carries the stock that its
  // sold-from field reads "N available" / "Out of stock" from.
  'invoice-product',
  'stock-movements',
  'invoice-order-material',
  'orders',
]

export function invalidateStock(queryClient: QueryClient) {
  for (const key of STOCK_KEYS)
    void queryClient.invalidateQueries({ queryKey: [key] })
}
