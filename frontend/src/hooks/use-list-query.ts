import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { apiClient } from '@/lib/api'

/** The envelope every list endpoint returns. */
export interface ListResponse<T> {
  data: T[]
  page: number
  perPage: number
  total: number
  pageCount: number
}

interface UseListQueryOptions<T, TResult = T> {
  /** Endpoint path, e.g. `/invoices`. */
  endpoint: string
  /** Query key prefix — the serialized request is appended to it. */
  queryKey: string
  /**
   * For a list nested under one record (a stocktake's sheet): inserted
   * between the prefix and the request, so `[queryKey, scope]` invalidates
   * that record's pages and nothing else.
   */
  scope?: string
  /** Serialized page, sort and filter state; see `useListParams`. */
  searchParams: URLSearchParams
  /** Applied to each row, for the few lists that reshape a field. */
  select?: (row: T) => TResult
  refetchInterval?: number
  /** Hold the request while it has nothing to answer. */
  enabled?: boolean
}

const EMPTY: never[] = []

/**
 * The one place a list endpoint is fetched. Every feature's list hook is a call
 * to this with its endpoint and key, so paging, filtering and sorting are not
 * re-implemented per feature.
 */
export function useListQuery<T, TResult = T>({
  endpoint,
  queryKey,
  scope,
  searchParams,
  select,
  refetchInterval,
  enabled,
}: UseListQueryOptions<T, TResult>) {
  const search = searchParams.toString()

  const query = useQuery({
    // The serialized request is part of the key, so each page and filter
    // combination is cached separately rather than overwriting the last.
    queryKey:
      scope === undefined ? [queryKey, search] : [queryKey, scope, search],
    queryFn: async (): Promise<ListResponse<T>> => {
      const response = await apiClient.get<ListResponse<T>>(
        `${endpoint}?${search}`,
      )

      return response.data
    },
    // Without this, every page or filter change drops back to the loading state
    // and the table flashes empty between requests.
    placeholderData: keepPreviousData,
    staleTime: 1000 * 60 * 5, // 5 minutes
    refetchInterval,
    enabled,
  })

  const rows = query.data?.data
  const data = (rows ? (select ? rows.map(select) : rows) : EMPTY) as TResult[]

  return {
    ...query,
    data,
    total: query.data?.total ?? 0,
    pageCount: query.data?.pageCount ?? 0,
  }
}
