import { useQuery } from '@tanstack/react-query'

import type { ListResponse } from '@/hooks/use-list-query'
import { apiClient } from '@/lib/api'
import { toApiSearchParams } from '@/lib/list-params'
import type { ListRequest } from '@/lib/list-params'
import type { Order } from '@/features/orders/types/orders'
import { designValuesFrom, hasAnyDesign } from '../lib/design-slots'
import type { DesignValues } from '../lib/design-slots'

export interface LastOrderDesigns {
  orderNumber: number
  /** The invoice's date, as the API sends it (`YYYY-MM-DD`). */
  invoiceDate: string
  designs: DesignValues
}

/** The `GET /orders` request for a customer's most recent, uncancelled order. */
export function lastOrderSearch(customerId: string): string {
  const request: ListRequest<Order> = {
    page: 1,
    perPage: 1,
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
        filterId: 'last-order-customer',
      },
      {
        id: 'outcome',
        value: 'cancelled',
        variant: 'select',
        operator: 'ne',
        filterId: 'last-order-outcome',
      },
    ],
    joinOperator: 'and',
  }
  return toApiSearchParams(request).toString()
}

/**
 * The design choices on a returning customer's most recent order, for the
 * order form's "Same as last time". `null` when the customer has no earlier
 * order, or its designs were all left blank. Keyed under `['orders']`, so it
 * is refreshed by every order and invoice mutation.
 */
export function useLastOrderDesigns(customerId: string | null | undefined) {
  const search = customerId ? lastOrderSearch(customerId) : ''
  return useQuery({
    queryKey: ['orders', search],
    enabled: Boolean(customerId),
    queryFn: async () =>
      (await apiClient.get<ListResponse<Order>>(`/orders?${search}`)).data,
    select: (response): LastOrderDesigns | null => {
      const order = response.data[0] as
        (Omit<Order, 'invoiceDate'> & { invoiceDate: string }) | undefined
      if (!order) return null
      const designs = designValuesFrom(order)
      if (!hasAnyDesign(designs)) return null
      return {
        orderNumber: order.orderNumber,
        invoiceDate: order.invoiceDate,
        designs,
      }
    },
    staleTime: 1000 * 60 * 5, // 5 minutes
  })
}
