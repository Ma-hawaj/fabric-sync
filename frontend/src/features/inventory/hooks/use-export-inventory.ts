import { fetchListRows, useListExport } from '@/hooks/use-list-export'
import {
  colourFilterRequest,
  inventoryExportSheet,
  keepMatching,
} from '../lib/inventory-export'
import type { Material, MaterialGroup } from '../types/inventory'

/**
 * The inventory table's export: the families it matches, in its order, with
 * only the colours that match its filters themselves — a family found by one
 * low colour exports that colour, not all twenty.
 */
async function fetchInventoryRows(
  request: URLSearchParams,
): Promise<MaterialGroup[]> {
  const colourRequest = colourFilterRequest(request)
  const [groups, colours] = await Promise.all([
    fetchListRows<MaterialGroup>('/material-groups', request),
    colourRequest
      ? fetchListRows<Material>('/materials', colourRequest)
      : Promise.resolve(null),
  ])
  if (!colours) return groups
  return keepMatching(groups, new Set(colours.map((colour) => colour.id)))
}

export function useExportInventory() {
  return useListExport<MaterialGroup>({
    endpoint: '/material-groups',
    filename: 'inventory',
    toSheet: inventoryExportSheet,
    fetchRows: fetchInventoryRows,
  })
}
