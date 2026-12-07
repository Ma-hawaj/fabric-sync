import { useForm } from '@tanstack/react-form'
import { useState } from 'react'
import { ArrowLeftIcon, PencilIcon, PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/permission-guard'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FieldLabel } from '@/components/ui/field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { NumberField, TextField } from '@/components/form/fields'
import { ApiError } from '@/lib/api'
import { CURRENCY } from '@/lib/currency'
import {
  useAllMaterialFamilies,
  useSaveMaterialFamily,
} from '../hooks/use-material-families'
import {
  materialFamilySchema,
  materialFamilyValues,
} from '../lib/material-family-schema'
import type { MaterialFamily } from '../types/material-family'
import { familyPriceLabel } from './colour-price-fields'

/**
 * Fabric families and their shared prices. Repricing a family here reprices
 * every colour that follows it; colours with their own price keep it unless
 * the edit also asks to apply the family price to them.
 */
export function MaterialFamiliesDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  // null: the list; 'new': the create form; a family: its edit form.
  const [editing, setEditing] = useState<MaterialFamily | 'new' | null>(null)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setEditing(null)
        onOpenChange(next)
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        {editing === null ? (
          <FamilyList onEdit={setEditing} />
        ) : (
          <FamilyForm
            key={editing === 'new' ? 'new' : editing.id}
            family={editing === 'new' ? null : editing}
            onDone={() => setEditing(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function FamilyList({
  onEdit,
}: {
  onEdit: (family: MaterialFamily | 'new') => void
}) {
  const { data: families, isLoading } = useAllMaterialFamilies()
  return (
    <>
      <DialogHeader>
        <DialogTitle>Fabric Families</DialogTitle>
        <DialogDescription>
          Colours of one fabric share their family&apos;s price. Change it here
          to reprice every colour that follows it.
        </DialogDescription>
      </DialogHeader>
      <PermissionGuard method="POST" path="/material-families">
        <div className="flex justify-end">
          <Button size="sm" onClick={() => onEdit('new')}>
            <PlusIcon className="h-4 w-4" />
            New Family
          </Button>
        </div>
      </PermissionGuard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Family</TableHead>
            <TableHead>Price ({CURRENCY}, junior · normal · large)</TableHead>
            <TableHead>Colours</TableHead>
            <TableHead>Stock</TableHead>
            <TableHead className="w-10" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {families.map((family) => (
            <TableRow key={family.id}>
              <TableCell className="font-medium">{family.name}</TableCell>
              <TableCell className="tabular-nums">
                {familyPriceLabel(family)}
              </TableCell>
              <TableCell>
                {family.colourCount}
                {family.overrideCount > 0 && (
                  <span className="text-muted-foreground">
                    {' '}
                    ({family.overrideCount} own price)
                  </span>
                )}
              </TableCell>
              <TableCell className="tabular-nums">
                {family.totalQuantity}
              </TableCell>
              <TableCell>
                <PermissionGuard method="PATCH" path="/material-families/:id">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit ${family.name}`}
                    onClick={() => onEdit(family)}
                  >
                    <PencilIcon className="h-4 w-4" />
                  </Button>
                </PermissionGuard>
              </TableCell>
            </TableRow>
          ))}
          {!isLoading && families.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={5}
                className="text-center text-sm text-muted-foreground"
              >
                No families yet.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </>
  )
}

function FamilyForm({
  family,
  onDone,
}: {
  family: MaterialFamily | null
  onDone: () => void
}) {
  const mutation = useSaveMaterialFamily()
  const form = useForm({
    defaultValues: materialFamilyValues(family),
    validators: { onSubmit: materialFamilySchema },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync({
        familyId: family?.id,
        values: value,
      })
      toast.promise(pending, {
        loading: 'Saving family...',
        success: (saved) => `${saved.name} saved.`,
        error: (error) =>
          error instanceof ApiError && error.status === 409
            ? 'A family with this name already exists.'
            : error instanceof ApiError
              ? error.message
              : 'Could not save this family.',
      })
      try {
        await pending
      } catch {
        return
      }
      onDone()
    },
  })
  const followers = family ? family.colourCount - family.overrideCount : 0
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {family ? `Edit ${family.name}` : 'New Family'}
        </DialogTitle>
        <DialogDescription>
          {family
            ? `The price applies to the ${followers} colour${followers === 1 ? '' : 's'} following this family.`
            : 'Name the fabric and set the price its colours will share.'}
        </DialogDescription>
      </DialogHeader>
      <TextField form={form} name="name" label="Name" />
      <div className="space-y-3">
        <p className="text-sm font-medium">
          Garment prices incl. VAT ({CURRENCY})
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <NumberField form={form} name="juniorPrice" label="Junior price" />
          <NumberField form={form} name="normalPrice" label="Normal price" />
          <NumberField form={form} name="largePrice" label="Large price" />
        </div>
      </div>
      {family && family.overrideCount > 0 && (
        <form.Field name="resetOverrides">
          {(field) => (
            <div className="flex items-center gap-2">
              <Checkbox
                id={field.name}
                checked={field.state.value}
                onCheckedChange={(checked) =>
                  field.handleChange(checked === true)
                }
              />
              <FieldLabel htmlFor={field.name}>
                Also apply to the {family.overrideCount} colour
                {family.overrideCount === 1 ? '' : 's'} with their own price
              </FieldLabel>
            </div>
          )}
        </form.Field>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          <ArrowLeftIcon className="h-4 w-4" />
          Back
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          Save Family
        </Button>
      </DialogFooter>
    </form>
  )
}
