import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { Package } from '../types/package'

/** One package; `null` holds the query on the "new" form. */
export function usePackage(packageId: string | null) {
  return useQuery({
    queryKey: ['packages', packageId],
    queryFn: async () =>
      (await apiClient.get<Package>(`/packages/${packageId}`)).data,
    enabled: packageId !== null,
    staleTime: 1000 * 60 * 5,
  })
}
