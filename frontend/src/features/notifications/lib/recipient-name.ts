import type { Recipient } from '../types'

/** A number staff typed in for one send belongs to no customer. */
export function recipientName(recipient: Pick<Recipient, 'customers'>) {
  return recipient.customers.map((c) => c.name).join(', ') || 'Other number'
}
