import { useMutation } from '@tanstack/react-query'

import { apiClient } from '@/lib/api'
import { datedFilename, downloadCsv, toCsv } from '@/lib/csv'
import type { ListResponse } from '@/hooks/use-list-query'
import { PAGE_KEY, PER_PAGE_KEY } from '@/lib/list-params'
import { inventoryExportRows } from '../lib/inventory-export'
import type { MaterialGroup } from '../types/inventory'

/**
 * Downloads the inventory as CSV — everything the table's current filters and
 * sort match, not just the page on screen. Paging is dropped from the request,
 * which tells the API to return every row. Resolves to the number of rows
 * written.
 */
export async function exportInventory(
  searchParams: URLSearchParams,
): Promise<number> {
  const request = new URLSearchParams(searchParams)
  request.delete(PAGE_KEY)
  request.delete(PER_PAGE_KEY)

  const { data } = await apiClient.get<ListResponse<MaterialGroup>>(
    `/material-groups?${request.toString()}`,
  )
  const rows = inventoryExportRows(data.data)
  downloadCsv(datedFilename('inventory'), toCsv(rows))
  return rows.length - 1
}

export function useExportInventory() {
  return useMutation({ mutationFn: exportInventory })
}
