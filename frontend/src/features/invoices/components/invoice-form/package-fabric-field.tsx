import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { fabricInRange } from '@/features/packages/types/package'
import { useMaterials } from '../../hooks/use-materials'
import type { InvoicePackageDraft } from '../../types/invoice-form'
import type { Material } from '../../types/materials'

function label(material: Material) {
  return material.sku ? `${material.name} (${material.sku})` : material.name
}

interface PackageFabricFieldProps {
  field: any
  /** The package this thobe was sold in. */
  soldIn: InvoicePackageDraft
  onPick: (material: Material | null) => void
}

/** The material picker for a packaged thobe: only fabrics in its price range. */
export function PackageFabricField({
  field,
  soldIn,
  onPick,
}: PackageFabricFieldProps) {
  const { data: materials, isPending, isError, refetch } = useMaterials()
  const options = materials.filter(
    (item) =>
      soldIn.keptMaterialIds.includes(item.id) ||
      fabricInRange(soldIn, item.normalPrice),
  )

  return (
    <Field
      className="lg:col-span-2"
      data-invalid={field.state.meta.errors.length > 0}
    >
      <FieldLabel htmlFor={field.name}>Material</FieldLabel>
      <Combobox
        items={options}
        itemToStringLabel={label}
        isItemEqualToValue={(a: Material, b: Material) => a.id === b.id}
        value={options.find((item) => item.id === field.state.value) ?? null}
        onValueChange={(material: Material | null) => onPick(material)}
      >
        <ComboboxInput
          id={field.name}
          placeholder="Search included fabrics..."
          className="w-full"
          showClear
        />
        <ComboboxContent>
          <ComboboxEmpty>
            {isPending
              ? 'Loading fabrics...'
              : isError
                ? 'Could not load fabrics.'
                : 'No included fabrics found.'}
          </ComboboxEmpty>
          <ComboboxList>
            {(material: Material) => (
              <ComboboxItem key={material.id} value={material}>
                {label(material)}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {isError && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load fabrics.</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
          >
            Retry
          </Button>
        </div>
      )}
      <FieldError errors={field.state.meta.errors} />
    </Field>
  )
}
