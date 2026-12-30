import { useState } from 'react'
import { ScissorsIcon } from 'lucide-react'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { useSoldProduct } from '../hooks/use-sold-product'
import { LogRepairDialog } from './log-repair-dialog'

/** Books a repair for one premade product line of a sale. */
export function RepairProductButton({ itemId }: { itemId: string }) {
  const [open, setOpen] = useState(false)
  return (
    <PermissionGuard method="POST" path="/repairs">
      <Button
        size="sm"
        variant="outline"
        className="mt-1.5"
        onClick={() => setOpen(true)}
      >
        <ScissorsIcon className="size-3.5" />
        Repair
      </Button>
      {open && (
        <ProductRepairDialog itemId={itemId} onClose={() => setOpen(false)} />
      )}
    </PermissionGuard>
  )
}

function ProductRepairDialog({
  itemId,
  onClose,
}: {
  itemId: string
  onClose: () => void
}) {
  const { data, isError, isFetching, isFetchedAfterMount, refetch } =
    useSoldProduct(itemId)
  // Wait for this opening's answer: a cached count may predate a return.
  const product = isFetchedAfterMount && data ? data : null
  const available = product !== null && product.available > 0
  return (
    <LogRepairDialog
      open
      product={available ? product : null}
      actionLabel="Log Repair"
      onOpenChange={(next) => !next && onClose()}
      garmentPicker={
        isFetching || !isFetchedAfterMount ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading item...
          </p>
        ) : isError || !product ? (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>Could not load this item. Please try again.</p>
            <Button variant="outline" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <p role="alert" className="text-sm text-destructive">
            {product.productName} has no pieces left to repair: they are already
            in repair or were returned.
          </p>
        )
      }
    />
  )
}
