import { Link } from '@tanstack/react-router'
import { UserIcon } from 'lucide-react'
import type { RowActionItem } from '@/components/data-table/row-actions'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

/**
 * The row menu's "View Customer" item: a link for one stored customer, a
 * submenu naming each when there are several, and nothing when the row has
 * none (a walk-in, or a gift card recipient).
 */
export function viewCustomerAction(
  parties: { customerId?: string | null; name: string; mobileNo?: string }[],
): RowActionItem | null {
  const customers = [
    ...new Map(
      parties.flatMap(({ customerId, name, mobileNo }) =>
        customerId
          ? [[customerId, { customerId, name, mobileNo }] as const]
          : [],
      ),
    ).values(),
  ]
  if (customers.length === 0) return null
  const item = {
    label: 'View Customer',
    permission: { method: 'GET', path: '/customers/:id' },
    icon: UserIcon,
  }
  const linkTo = (customerId: string) => (
    <Link to="/customers/$customerId" params={{ customerId }} />
  )
  if (customers.length === 1)
    return { ...item, render: linkTo(customers[0].customerId) }
  return {
    ...item,
    submenu: customers.map(({ customerId, name, mobileNo }) => (
      <DropdownMenuItem key={customerId} render={linkTo(customerId)}>
        {/* The number tells apart customers who share a name. */}
        <div>
          {name}
          {mobileNo && (
            <div dir="ltr" className="text-xs text-muted-foreground">
              {mobileNo}
            </div>
          )}
        </div>
      </DropdownMenuItem>
    )),
  }
}
