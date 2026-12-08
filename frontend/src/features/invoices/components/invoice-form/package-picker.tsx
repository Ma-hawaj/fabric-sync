import { useState } from 'react'
import { BoxesIcon } from 'lucide-react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { Button } from '@/components/ui/button'
import type { Package } from '@/features/packages/types/package'
import type { PickerFilter } from '@/lib/async-combobox'
import { CURRENCY } from '@/lib/currency'

const ACTIVE: readonly PickerFilter[] = [
  { id: 'isActive', value: true, variant: 'boolean', operator: 'eq' },
]

/**
 * An "Add Package" button that opens the catalog search only when asked, so a
 * sale without packages never requests it. Picking one adds it.
 */
export function PackagePicker({ onPick }: { onPick: (item: Package) => void }) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <BoxesIcon className="size-4" />
        Add Package
      </Button>
    )
  }
  return (
    <div className="w-full sm:w-64">
      <AsyncCombobox<Package>
        id="add-package"
        endpoint="/packages"
        queryKey="invoice-package"
        searchField="name"
        filters={ACTIVE}
        toOption={(item) => ({
          value: item.id,
          label: `${item.name} — ${CURRENCY} ${item.price.toFixed(2)}`,
        })}
        value={null}
        onValueChange={() => {}}
        onSelectRow={(item) => {
          if (!item) return
          onPick(item)
          setOpen(false)
        }}
        placeholder="Add a package..."
        emptyMessage="No packages found."
      />
    </div>
  )
}
