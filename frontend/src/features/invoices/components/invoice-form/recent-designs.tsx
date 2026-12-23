import { CheckIcon, HistoryIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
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
 * A returning customer's last few designs, each with a button that puts it on
 * this order. Only a catalog that loaded (`catalogReady`) can say which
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
  if (designs.length === 0) return null
  const title = designs.length === 1 ? 'Last design' : 'Recent designs'
  return (
    <section aria-label={title} className="space-y-1.5">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <HistoryIcon className="size-3.5" />
        {title}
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
                      <>
                        . None of these are in the design catalog, so choose the
                        designs below.
                      </>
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
                  onClick={() => onUse(usable.designs)}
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
    </section>
  )
}
