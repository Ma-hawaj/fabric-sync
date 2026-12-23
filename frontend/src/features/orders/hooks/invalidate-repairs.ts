import type { QueryClient } from '@tanstack/react-query'

/**
 * Everything a repair write makes stale: the repairs themselves, the order they
 * belong to, their invoice and its payments, and how many pieces of a sold
 * product are still free to book in.
 */
export function invalidateRepairs(queryClient: QueryClient) {
  for (const key of [
    'orders',
    'invoices',
    'repairs',
    'sold-product',
    'repair-product-picker',
    'repair-extra-product',
  ])
    void queryClient.invalidateQueries({ queryKey: [key] })
}
