import { useListQuery } from '@/hooks/use-list-query'
import type { Package } from '../types/package'

export function usePackages(searchParams: URLSearchParams) {
  return useListQuery<Package>({
    endpoint: '/packages',
    queryKey: 'packages',
    searchParams,
  })
}
