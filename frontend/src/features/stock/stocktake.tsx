import * as React from 'react'
import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { SearchIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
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
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { TextareaField } from '@/components/form/fields'
import type { AnyFormApi } from '@/components/form/fields'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import { stockLocations } from '@/features/locations/lib/location-filters'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useConfirmStocktake } from './hooks/use-confirm-stocktake'
import { useStocktakeSheet } from './hooks/use-stocktake-sheet'
import { formatChange } from './lib/stock-history'
import {
  createStocktakeForm,
  mergeSheet,
  sheetRowVisible,
  stocktakePayload,
  stocktakeSchema,
  summarizeStocktake,
} from './lib/stocktake-schema'
import type { StocktakeFormValues } from './lib/stocktake-schema'
import type { ConfirmStocktakeInput, StocktakeSheetRow } from './types/stock'

/**
 * A physical count of one location. Staff pick the location, type what they
 * counted against the system quantity, review the variance and confirm. The
 * server sets every counted item to its count in one transaction, writing a
 * `stocktake` movement for each one that changed.
 */
export function StocktakePage() {
  const { data: locations } = useAllLocations()
  const countable = stockLocations(locations)
  const [locationId, setLocationId] = useState('')
  const sheet = useStocktakeSheet(locationId)

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold leading-tight tracking-tight">
          Stocktake
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          Count a location, compare with the system, and confirm the differences
          as stock adjustments.
        </p>
      </div>

      <Field className="max-w-sm">
        <FieldLabel htmlFor="stocktake-location">Location</FieldLabel>
        <Select
          items={countable.map((location) => ({
            value: location.id,
            label: location.name,
          }))}
          value={locationId}
          onValueChange={(value) => setLocationId(value ?? '')}
        >
          <SelectTrigger id="stocktake-location" className="w-full">
            <SelectValue placeholder="Pick the location you are counting..." />
          </SelectTrigger>
          <SelectContent>
            {countable.map((location) => (
              <SelectItem key={location.id} value={location.id}>
                {location.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {locationId && sheet.isLoading && (
        <p className="text-sm text-muted-foreground">Loading the sheet…</p>
      )}
      {locationId && sheet.isError && (
        <p className="text-sm text-destructive">
          Could not load this location's stock. Please try again.
        </p>
      )}
      {locationId && sheet.data && (
        // Remounted per location so a new count never inherits the last one.
        <StocktakeForm
          key={locationId}
          locationId={locationId}
          sheet={sheet.data}
        />
      )}
    </div>
  )
}

function StocktakeForm({
  locationId,
  sheet,
}: {
  locationId: string
  sheet: StocktakeSheetRow[]
}) {
  const navigate = useNavigate()
  const confirm = useConfirmStocktake()
  const [search, setSearch] = useState('')
  const [stockedOnly, setStockedOnly] = useState(true)
  const [review, setReview] = useState<ConfirmStocktakeInput | null>(null)

  const form = useForm({
    defaultValues: createStocktakeForm(locationId, sheet),
    validators: { onSubmit: stocktakeSchema },
    onSubmit: ({ value }) => setReview(stocktakePayload(value)),
  })

  // A refetched sheet (after a 409, or another tab's change) brings new system
  // quantities; keep what staff already counted.
  const firstSheet = React.useRef(sheet)
  React.useEffect(() => {
    if (sheet === firstSheet.current) return
    form.setFieldValue('lines', mergeSheet(form.state.values.lines, sheet))
  }, [sheet, form])

  async function submit(payload: ConfirmStocktakeInput) {
    const pending = confirm.mutateAsync(payload)
    toast.promise(pending, {
      loading: 'Confirming stocktake...',
      success: (result) =>
        result.adjustedLines === 0
          ? `Stocktake confirmed: all ${result.countedLines} counts matched.`
          : `Stocktake confirmed: ${result.adjustedLines} of ${result.countedLines} items adjusted.`,
      error: (e) =>
        e instanceof ApiError && e.status === 409
          ? 'Stock changed while you were counting. The system quantities are refreshed — review the variances and confirm again.'
          : e instanceof ApiError
            ? e.message
            : 'Could not confirm this stocktake.',
    })
    try {
      await pending
    } catch {
      setReview(null)
      return
    }
    setReview(null)
    await navigate({ to: '/stock-movements' })
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void form.handleSubmit()
      }}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <SearchIcon className="pointer-events-none absolute start-2.5 top-2 size-4 text-muted-foreground" />
          <Input
            aria-label="Search items"
            placeholder="Search name, family or SKU..."
            value={search}
            className="h-8 ps-8"
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={stockedOnly}
            onCheckedChange={(checked) => setStockedOnly(checked === true)}
          />
          Only items recorded here
        </label>
      </div>

      <form.Subscribe selector={(state) => state.values.lines}>
        {(lines) => (
          <SheetTable
            form={form}
            sheet={sheet}
            lines={lines}
            search={search}
            stockedOnly={stockedOnly}
          />
        )}
      </form.Subscribe>

      <form.Field name="lines">
        {(field) => <FieldError errors={field.state.meta.errors} />}
      </form.Field>

      <div className="max-w-xl">
        <TextareaField form={form} name="note" label="Note (optional)" />
      </div>

      <form.Subscribe selector={(state) => state.values.lines}>
        {(lines) => {
          const summary = summarizeStocktake(lines)
          return (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/40 px-4 py-3">
              <div className="text-sm">
                <span className="font-medium">{summary.counted}</span> counted ·{' '}
                <span className="font-medium">{summary.adjusted}</span> with a
                variance · net{' '}
                <span className="font-medium tabular-nums">
                  {formatChange(summary.netVariance)}
                </span>
              </div>
              <Button type="submit" disabled={confirm.isPending}>
                Review &amp; Confirm
              </Button>
            </div>
          )
        }}
      </form.Subscribe>

      <Dialog
        open={review !== null}
        onOpenChange={(open) => !open && setReview(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm stocktake</DialogTitle>
            <DialogDescription>
              Every counted item at this location is set to its count.
            </DialogDescription>
          </DialogHeader>
          {review && <ReviewSummary values={form.state.values} sheet={sheet} />}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReview(null)}
            >
              Keep counting
            </Button>
            <Button
              type="button"
              disabled={confirm.isPending || review === null}
              onClick={() => review && void submit(review)}
            >
              Confirm Stocktake
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  )
}

function SheetTable({
  form,
  sheet,
  lines,
  search,
  stockedOnly,
}: {
  form: AnyFormApi
  sheet: StocktakeSheetRow[]
  lines: StocktakeFormValues['lines']
  search: string
  stockedOnly: boolean
}) {
  const visible = sheet.flatMap((row, index) =>
    sheetRowVisible(row, search, stockedOnly, lines[index]?.counted !== '')
      ? [{ row, index }]
      : [],
  )
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Item</TableHead>
            <TableHead className="w-28">Kind</TableHead>
            <TableHead className="w-28 text-end">System</TableHead>
            <TableHead className="w-36">Counted</TableHead>
            <TableHead className="w-28 text-end">Variance</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={5}
                className="text-center text-muted-foreground"
              >
                No items match.
              </TableCell>
            </TableRow>
          )}
          {visible.map(({ row, index }) => (
            <TableRow key={`${row.itemKind}:${row.itemId}`}>
              <TableCell>
                <div className="font-medium">{row.name}</div>
                <div className="text-xs text-muted-foreground">
                  {[row.family, row.sku].filter(Boolean).join(' · ')}
                </div>
              </TableCell>
              <TableCell>
                <Badge variant="outline">
                  {row.itemKind === 'material' ? 'Material' : 'Product'}
                </Badge>
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {lines[index]?.expected ?? row.systemQuantity} {row.unit ?? ''}
              </TableCell>
              <TableCell>
                <form.Field name={`lines[${index}].counted`}>
                  {(field: any) => (
                    <div>
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="0.01"
                        aria-label={`Counted ${row.name}`}
                        aria-invalid={field.state.meta.errors.length > 0}
                        className="h-8"
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(event) =>
                          field.handleChange(
                            event.target.value === ''
                              ? ''
                              : Number(event.target.value),
                          )
                        }
                      />
                      <FieldError errors={field.state.meta.errors} />
                    </div>
                  )}
                </form.Field>
              </TableCell>
              <TableCell className="text-end">
                <Variance line={lines[index]} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function Variance({
  line,
}: {
  line: StocktakeFormValues['lines'][number] | undefined
}) {
  if (!line || line.counted === '')
    return <span className="text-muted-foreground">—</span>
  const variance = Math.round((line.counted - line.expected) * 100) / 100
  return (
    <span
      className={cn(
        'font-medium tabular-nums',
        variance > 0 && 'text-success',
        variance < 0 && 'text-destructive',
        variance === 0 && 'text-muted-foreground',
      )}
    >
      {formatChange(variance)}
    </span>
  )
}

function ReviewSummary({
  values,
  sheet,
}: {
  values: StocktakeFormValues
  sheet: StocktakeSheetRow[]
}) {
  const changed = values.lines.flatMap((line, index) => {
    if (line.counted === '' || line.counted === line.expected) return []
    return [{ line, row: sheet[index] }]
  })
  const summary = summarizeStocktake(values.lines)
  return (
    <div className="space-y-3 text-sm">
      <p>
        {summary.counted} items counted, {summary.adjusted} will be adjusted.
      </p>
      {changed.length > 0 && (
        <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
          {changed.map(({ line, row }) => (
            <li
              key={`${line.itemKind}:${line.itemId}`}
              className="flex justify-between gap-3"
            >
              <span className="truncate">{row.name}</span>
              <span className="shrink-0 tabular-nums">
                {line.expected} → {line.counted} <Variance line={line} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
