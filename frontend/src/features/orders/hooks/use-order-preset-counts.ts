import { useQueries } from '@tanstack/react-query'

import { apiClient } from '@/lib/api'
import { toApiSearchParams } from '@/lib/list-params'
import type { ListResponse } from '@/hooks/use-list-query'
import { ORDER_PRESETS, presetFilters } from '../lib/order-presets'
import type { OrderPresetId } from '../lib/order-presets'

/**
 * How many orders each quick filter would show. Each count is the same
 * `GET /orders` request the preset opens, asking for one row and reading the
 * envelope's `total` — so a count can't disagree with the list behind it. The
 * key sits under `['orders']`, so every order mutation's invalidation refreshes
 * the counts too.
 */
export function useOrderPresetCounts(today: Date) {
  const results = useQueries({
    queries: ORDER_PRESETS.map((preset) => {
      const search = toApiSearchParams({
        page: 1,
        perPage: 1,
        sorting: [],
        filters: presetFilters(preset, today),
        joinOperator: 'and',
      }).toString()
      return {
        queryKey: ['orders', search],
        queryFn: async () =>
          (await apiClient.get<ListResponse<unknown>>(`/orders?${search}`))
            .data,
        select: (response: ListResponse<unknown>) => response.total,
        staleTime: 1000 * 60 * 5, // 5 minutes
      }
    }),
  })

  return Object.fromEntries(
    ORDER_PRESETS.map((preset, index) => [preset.id, results[index]?.data]),
  ) as Record<OrderPresetId, number | undefined>
}
