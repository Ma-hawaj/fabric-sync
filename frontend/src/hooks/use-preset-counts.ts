import { useQueries } from '@tanstack/react-query'

import { apiClient } from '@/lib/api'
import { toApiSearchParams } from '@/lib/list-params'
import { presetFilters } from '@/lib/table-presets'
import type { TablePreset } from '@/lib/table-presets'
import type { ListResponse } from '@/hooks/use-list-query'

/**
 * How many rows each quick filter would show. Each count is the same list
 * request the preset opens, asking for one row and reading the envelope's
 * `total` — so a count can't disagree with the list behind it. The key sits
 * under `[queryName]`, the list's own key, so every mutation that invalidates
 * the list refreshes the counts too.
 */
export function usePresetCounts({
  queryName,
  endpoint,
  presets,
  today,
}: {
  queryName: string
  endpoint: string
  presets: TablePreset[]
  today: Date
}) {
  const results = useQueries({
    queries: presets.map((preset) => {
      const search = toApiSearchParams({
        page: 1,
        perPage: 1,
        sorting: [],
        filters: presetFilters(preset, today),
        joinOperator: 'and',
      }).toString()
      return {
        queryKey: [queryName, search],
        queryFn: async () =>
          (await apiClient.get<ListResponse<unknown>>(`${endpoint}?${search}`))
            .data,
        select: (response: ListResponse<unknown>) => response.total,
        staleTime: 1000 * 60 * 5, // 5 minutes
      }
    }),
  })

  return Object.fromEntries(
    presets.map((preset, index) => [preset.id, results[index]?.data]),
  ) as Record<string, number | undefined>
}
