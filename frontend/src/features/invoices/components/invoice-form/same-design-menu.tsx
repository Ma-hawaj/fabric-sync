import { LinkIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { DesignOption } from '@/features/design-options/types/design-option'
import type { InvoiceOrderDraft } from '../../types/invoice-form'
import {
  describeDesigns,
  designValuesFrom,
  hasAnyDesign,
} from '../../lib/design-slots'

/**
 * Lets an order take its designs from another of the customer's orders — a
 * package thobe or not — which it then follows until it is given its own.
 */
export function SameDesignMenu({
  orderName,
  targets,
  options,
  onFollow,
}: {
  orderName: string
  targets: { key: string; orderNumber: number; order: InvoiceOrderDraft }[]
  options: DesignOption[]
  onFollow: (key: string) => void
}) {
  if (targets.length === 0) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button type="button" variant="outline" size="sm" />}
      >
        <LinkIcon className="size-3.5" />
        Same design as…
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            Give {orderName.toLowerCase()} the designs of
          </DropdownMenuLabel>
          {targets.map(({ key, orderNumber, order }) => {
            const designs = designValuesFrom(order)
            return (
              <DropdownMenuItem
                key={key}
                onClick={() => onFollow(key)}
                className="flex-col items-start gap-0.5"
              >
                <span className="font-medium">
                  Order {orderNumber}
                  {order.packageKey && (
                    <span className="font-normal text-muted-foreground">
                      {' '}
                      · in package
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground">
                  {hasAnyDesign(designs)
                    ? describeDesigns(designs, options)
                    : 'No designs chosen yet'}
                </span>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
