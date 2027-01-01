import { useListQuery } from '@/hooks/use-list-query'
import type { Order } from '../types/orders'

const ENDPOINT = '/orders'
const QUERY_KEY = 'orders'

/** An order as the API sends it, its dates still text. */
export type OrderResponse = Omit<
  Order,
  'invoiceDate' | 'collectedAt' | 'urgentCharge'
> & {
  invoiceDate: string
  collectedAt: string | null
  urgentCharge?: number
}

// The date filter and the invoice-date column both work on a real `Date`.
export const toOrder = (order: OrderResponse): Order => ({
  ...order,
  urgentCharge: order.urgentCharge ?? 0,
  invoiceDate: new Date(order.invoiceDate),
  collectedAt: order.collectedAt ? new Date(order.collectedAt) : null,
})

export function useOrders(searchParams: URLSearchParams) {
  return useListQuery<OrderResponse, Order>({
    endpoint: ENDPOINT,
    queryKey: QUERY_KEY,
    searchParams,
    select: toOrder,
  })
}
