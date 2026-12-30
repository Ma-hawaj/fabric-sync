import { useListExport } from '@/hooks/use-list-export'
import { orderExportSheet } from '../lib/order-export'
import { toOrder } from './use-orders'
import type { OrderResponse } from './use-orders'

/** The orders table's export: every order its filters match, one row each. */
export function useExportOrders() {
  return useListExport<OrderResponse>({
    endpoint: '/orders',
    filename: 'orders',
    toSheet: (orders, columns) =>
      orderExportSheet(orders.map(toOrder), columns),
  })
}
