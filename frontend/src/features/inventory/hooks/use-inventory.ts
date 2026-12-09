import { useListQuery } from '@/hooks/use-list-query'
import type { Material, MaterialGroup } from '../types/inventory'

const ALL = new URLSearchParams()

/**
 * The inventory table: one row per fabric family (colours nested) or per
 * material outside any family, paged by family on the server.
 */
export function useInventoryGroups(searchParams: URLSearchParams) {
  return useListQuery<MaterialGroup>({
    endpoint: '/material-groups',
    queryKey: 'material-groups',
    searchParams,
  })
}

/**
 * The whole material list, unpaginated — for pickers that genuinely need every
 * row. An empty request omits `perPage`, which tells the API not to page.
 */
export function useAllInventory() {
  return useListQuery<Material>({
    endpoint: '/materials',
    queryKey: 'materials',
    searchParams: ALL,
  })
}
