import type { InvoiceFormValues } from '../types/invoice-form'

/**
 * Whether the invoice has anything to make. A sale without orders is handed
 * over on the spot, so it has no collection branch or target date.
 */
export function hasOrders(values: Pick<InvoiceFormValues, 'customers'>) {
  return values.customers.some((customer) => customer.orders.length > 0)
}
