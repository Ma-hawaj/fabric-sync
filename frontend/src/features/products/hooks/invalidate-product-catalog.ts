import type { QueryClient } from '@tanstack/react-query'

/**
 * Everything that shows products, their families or the sizes a package
 * offers: the tables, the pickers (each server-searched picker caches under
 * its own key), and packages, whose "any size" items list their family's
 * active sizes. A product or family save changes any of them — a price, a
 * name, a new size or a size moved between families — so all are refreshed.
 */
const CATALOG_KEYS = [
  'products',
  'product-families',
  'product-family-picker',
  'invoice-product',
  'package-product',
  'package-product-family',
  'packages',
  'invoice-package',
] as const

export function invalidateProductCatalog(queryClient: QueryClient) {
  for (const key of CATALOG_KEYS)
    void queryClient.invalidateQueries({ queryKey: [key] })
}
