import { CheckIcon, HistoryIcon } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { DesignOption } from '@/features/design-options/types/design-option'
import { formatDate } from '@/lib/format'
import type { RecentDesign } from '../../hooks/use-recent-order-designs'
import {
  describeDesigns,
  sameDesigns,
  usableDesigns,
} from '../../lib/design-slots'
import type { DesignSlotField, DesignValues } from '../../lib/design-slots'

/**
 * A returning customer's last few designs, behind a button so they take no
 * room until wanted; each has a button that puts it on this order and closes
 * the list. Only a catalog that loaded (`catalogReady`) can say which
 * options are still offered: until then the designs are listed without
 * buttons, and nothing is called missing.
 */
export function RecentDesigns({
  designs,
  options,
  catalogReady,
  current,
  onUse,
}: {
  designs: RecentDesign[]
  options: DesignOption[]
  catalogReady: boolean
  current: Partial<Record<DesignSlotField, string>>
  onUse: (designs: Partial<DesignValues>) => void
}) {
  const [open, setOpen] = useState(false)
  if (designs.length === 0) return null
  const title = designs.length === 1 ? 'Last design' : 'Recent designs'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button type="button" variant="outline" size="sm" />}
      >
        <HistoryIcon className="size-3.5" />
        {title}
        {designs.length > 1 && (
          <span className="text-muted-foreground">({designs.length})</span>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={title}
        className="w-[min(34rem,calc(100vw-2rem))] gap-2 p-3"
      >
        <p className="text-xs font-medium text-muted-foreground">
          {title} of this customer
        </p>
        <ul className="divide-y rounded-lg border">
          {designs.map((recent) => {
            const usable = catalogReady
              ? usableDesigns(recent.designs, options)
              : null
            const chosen =
              usable?.copyable && sameDesigns(current, usable.designs)
            const reference = `ORD-${recent.orderNumber}`
            return (
              <li
                key={recent.orderNumber}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-medium">
                    {reference} ·{' '}
                    {formatDate(recent.invoiceDate, { month: 'short' })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {describeDesigns(recent.designs, options)}
                    {usable &&
                      usable.unavailable.length > 0 &&
                      (usable.copyable ? (
                        <>
                          {' '}
                          ({usable.unavailable.join(', ')}{' '}
                          {usable.unavailable.length === 1 ? 'isn’t' : 'aren’t'}{' '}
                          in the design catalog and won’t be copied)
                        </>
                      ) : (
                        <>. None of these are in the design catalog.</>
                      ))}
                  </p>
                </div>
                {usable?.copyable && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    disabled={chosen}
                    aria-label={
                      chosen
                        ? `Designs of ${reference} chosen`
                        : `Use the designs of ${reference}`
                    }
                    onClick={() => {
                      onUse(usable.designs)
                      setOpen(false)
                    }}
                  >
                    {chosen ? (
                      <>
                        <CheckIcon className="size-3.5" />
                        Chosen
                      </>
                    ) : (
                      'Use'
                    )}
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
