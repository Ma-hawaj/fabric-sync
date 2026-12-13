import { useMutation } from '@tanstack/react-query'

import { apiClient } from '@/lib/api'
import { PAGE_KEY, PER_PAGE_KEY } from '@/lib/list-params'
import { downloadSheet } from '@/lib/sheet-export'
import type { ExportFormat, ExportSheet } from '@/lib/sheet-export'
import type { ListResponse } from './use-list-query'

interface UseListExportOptions<T> {
  /** List endpoint, e.g. `/products`. */
  endpoint: string
  /** File name stem; the date and extension are appended. */
  filename: string
  /** Turns every matching row into the sheet to write. */
  toSheet: (rows: T[]) => ExportSheet
}

export interface ListExportRequest {
  /** The table's current request; its paging is dropped. */
  searchParams: URLSearchParams
  format: ExportFormat
}

/**
 * Exports a list page's table: everything its current filters and sort
 * match, not just the page on screen. Paging is dropped from the request,
 * which tells the API to return every row. Resolves to the number of data
 * rows written.
 */
export function useListExport<T>({
  endpoint,
  filename,
  toSheet,
}: UseListExportOptions<T>) {
  return useMutation({
    mutationFn: async ({ searchParams, format }: ListExportRequest) => {
      const request = new URLSearchParams(searchParams)
      request.delete(PAGE_KEY)
      request.delete(PER_PAGE_KEY)

      const { data } = await apiClient.get<ListResponse<T>>(
        `${endpoint}?${request.toString()}`,
      )
      const sheet = toSheet(data.data)
      await downloadSheet(sheet, format, filename)
      return sheet.rows.length
    },
  })
}
