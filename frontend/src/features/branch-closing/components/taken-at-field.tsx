import { useState } from 'react'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { ORDER_RECEIVING_FILTERS } from '@/features/locations/lib/location-filters'
import type { Location } from '@/features/locations/types/location'

export interface TakenAt {
  /** Null leaves it to the server, which uses the invoice's own branch. */
  branchId: string | null
  choose: (branchId: string | null) => void
  /** Back to the default, for a dialog that stays mounted between uses. */
  reset: () => void
  labelFor: (branchId: string) => string | null
}

/** The branch whose drawer money goes through; starts at the user's own. */
export function useTakenAt(): TakenAt {
  const preferred = useApplicableDefaultLocation('receiving')
  // Undefined until staff touch the picker, so a late-loading default applies.
  const [chosen, setChosen] = useState<string | null>()
  return {
    branchId: chosen === undefined ? (preferred?.id ?? null) : chosen,
    choose: setChosen,
    reset: () => setChosen(undefined),
    labelFor: (id) => (id === preferred?.id ? preferred.name : null),
  }
}

export function TakenAtField({
  id,
  takenAt,
  label = 'Taken at',
}: {
  id: string
  takenAt: TakenAt
  label?: string
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <AsyncCombobox<Location>
        id={id}
        endpoint="/locations"
        queryKey="taken-at-branch"
        searchField="name"
        filters={ORDER_RECEIVING_FILTERS}
        toOption={(location) => ({ value: location.id, label: location.name })}
        getValueLabel={takenAt.labelFor}
        value={takenAt.branchId}
        onValueChange={takenAt.choose}
        placeholder="The invoice's branch"
        emptyMessage="No active branches found."
      />
      <FieldDescription>
        Counted in this branch&rsquo;s closing for today.
      </FieldDescription>
    </Field>
  )
}
