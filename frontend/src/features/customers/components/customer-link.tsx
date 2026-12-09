import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * A customer reference that opens the customer's page. Every place that names
 * a customer renders through this, so the link looks and behaves the same
 * everywhere. Without an id (a walk-in, a party that isn't a stored customer)
 * it falls back to plain text rather than a dead link.
 */
export function CustomerLink({
  customerId,
  className,
  children,
}: {
  customerId: string | null | undefined
  className?: string
  children: ReactNode
}) {
  if (!customerId) return <span className={className}>{children}</span>
  return (
    <Link
      to="/customers/$customerId"
      params={{ customerId }}
      // Tables may react to a row click; following the link is the only
      // thing a click on the name should do.
      onClick={(event) => event.stopPropagation()}
      className={cn('text-info hover:underline', className)}
    >
      {children}
    </Link>
  )
}
