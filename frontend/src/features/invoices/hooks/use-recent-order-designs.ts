import { useQuery } from '@tanstack/react-query'

import type { ListResponse } from '@/hooks/use-list-query'
import { apiClient } from '@/lib/api'
import { toApiSearchParams } from '@/lib/list-params'
import type { ListRequest } from '@/lib/list-params'
import type { Order } from '@/features/orders/types/orders'
import {
  designValuesFrom,
  hasAnyDesign,
  sameDesigns,
} from '../lib/design-slots'
import type { DesignSlotField, DesignValues } from '../lib/design-slots'

/** How many different designs the order form offers to reuse. */
export const RECENT_DESIGNS = 3
/**
 * How many of the customer's latest orders are looked through for them: a
 * customer who orders the same design over and over still gets older,
 * different ones, without paging through their whole history.
 */
const ORDERS_SCANNED = 20

export interface RecentDesign {
  /** The latest order with this design. */
  orderNumber: number
  /** That order's invoice date, as the API sends it (`YYYY-MM-DD`). */
  invoiceDate: string
  designs: DesignValues
}

/** The `GET /orders` request for a customer's latest uncancelled orders. */
export function recentOrdersSearch(customerId: string): string {
  const request: ListRequest<Order> = {
    page: 1,
    perPage: ORDERS_SCANNED,
    sorting: [
      { id: 'invoiceDate', desc: true },
      { id: 'orderNumber', desc: true },
    ],
    filters: [
      {
        id: 'customerId',
        value: customerId,
        variant: 'text',
        operator: 'eq',
        filterId: 'recent-orders-customer',
      },
      {
        id: 'outcome',
        value: 'cancelled',
        variant: 'select',
        operator: 'ne',
        filterId: 'recent-orders-outcome',
      },
    ],
    joinOperator: 'and',
  }
  return toApiSearchParams(request).toString()
}

/** The fields of a `GET /orders` row this reads, as the API sends them. */
type OrderRow = Pick<Order, 'orderNumber'> & {
  invoiceDate: string
} & Partial<Record<DesignSlotField, string | null>>

/**
 * The newest-first orders reduced to their different designs: an order whose
 * designs were all left blank is skipped, and a design seen on a newer order
 * is not repeated.
 */
export function recentDesigns(
  orders: OrderRow[],
  limit = RECENT_DESIGNS,
): RecentDesign[] {
  const found: RecentDesign[] = []
  for (const order of orders) {
    if (found.length === limit) break
    const designs = designValuesFrom(order)
    if (!hasAnyDesign(designs)) continue
    if (found.some((seen) => sameDesigns(seen.designs, designs))) continue
    found.push({
      orderNumber: order.orderNumber,
      invoiceDate: order.invoiceDate,
      designs,
    })
  }
  return found
}

/**
 * A returning customer's recent designs, newest first, for the order form to
 * reuse. Keyed under `['orders']`, so it is refreshed by every order and
 * invoice mutation.
 */
export function useRecentOrderDesigns(customerId: string | null | undefined) {
  const search = customerId ? recentOrdersSearch(customerId) : ''
  return useQuery({
    queryKey: ['orders', search],
    enabled: Boolean(customerId),
    queryFn: async () =>
      (await apiClient.get<ListResponse<OrderRow>>(`/orders?${search}`)).data,
    select: (response) => recentDesigns(response.data),
    staleTime: 1000 * 60 * 5, // 5 minutes
  })
}
