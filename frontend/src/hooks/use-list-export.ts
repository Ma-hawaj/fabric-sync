import { useMutation } from '@tanstack/react-query'

import { apiClient } from '@/lib/api'
import { NoExportColumnsError } from '@/lib/export-columns'
import { PAGE_KEY, PER_PAGE_KEY } from '@/lib/list-params'
import { downloadSheet } from '@/lib/sheet-export'
import type { ExportFormat, ExportSheet } from '@/lib/sheet-export'
import type { ListResponse } from './use-list-query'

interface UseListExportOptions<T> {
  /** List endpoint, e.g. `/products`. */
  endpoint: string
  /** File name stem; the date and extension are appended. */
  filename: string
  /**
   * Turns every matching row into the sheet to write. `columns` are the ids
   * picked in the export dialog, empty for an export that offers no choice.
   */
  toSheet: (rows: T[], columns: string[]) => ExportSheet | Promise<ExportSheet>
  /**
   * Loads the rows instead of one GET of `endpoint`, for an export that needs
   * more than the table's own request. Given that request with paging dropped.
   */
  fetchRows?: (request: URLSearchParams) => Promise<T[]>
}

export interface ListExportRequest {
  /** The table's current request; its paging is dropped. */
  searchParams: URLSearchParams
  format: ExportFormat
  /** The picked columns' ids, for an export that offers a choice. */
  columns?: string[]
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
  fetchRows,
}: UseListExportOptions<T>) {
  return useMutation({
    mutationFn: async ({
      searchParams,
      format,
      columns = [],
    }: ListExportRequest) => {
      const request = new URLSearchParams(searchParams)
      request.delete(PAGE_KEY)
      request.delete(PER_PAGE_KEY)

      const rows = fetchRows
        ? await fetchRows(request)
        : await fetchListRows<T>(endpoint, request)
      const sheet = await toSheet(rows, columns)
      if (sheet.columns.length === 0) throw new NoExportColumnsError()
      await downloadSheet(sheet, format, filename)
      return sheet.rows.length
    },
  })
}

/** Every row `endpoint` returns for `request` (which should carry no paging). */
export async function fetchListRows<T>(
  endpoint: string,
  request: URLSearchParams,
): Promise<T[]> {
  const { data } = await apiClient.get<ListResponse<T>>(
    `${endpoint}?${request.toString()}`,
  )
  return data.data
}
