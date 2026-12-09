import { useEffect, useMemo, useState } from 'react'
import { Loader2Icon, PrinterIcon, WandSparklesIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { BarcodeTextError, code128Values } from '@/lib/barcode/code128'
import { assignGeneratedSku } from '@/lib/barcode/generate-sku'
import {
  LABEL_SIZES,
  labelSheetHtml,
  repeatLabels,
} from '@/lib/barcode/label-sheet'
import type {
  LabelContent,
  LabelLayout,
  LabelSymbology,
} from '@/lib/barcode/label-sheet'
import { printHtmlDocument } from '@/lib/print-document'
import { cn } from '@/lib/utils'

/** One item a label can be printed for. */
export interface LabelItem {
  id: string
  name: string
  sku: string | null
  /** A short second line on the label, such as the price. */
  detail?: string
}

interface PrintLabelsDialogProps {
  /** The items to label; `null` closes the dialog. */
  items: LabelItem[] | null
  onOpenChange: (open: boolean) => void
  title: string
  /** Letter that starts a generated SKU: `P` for products, `F` for fabrics. */
  skuPrefix: string
  /**
   * Saves a generated SKU on an item. Leave it out when the user can't edit
   * the item; items without a SKU are then only reported.
   */
  saveSku?: (item: LabelItem, sku: string) => Promise<void>
}

const LAYOUTS: Record<string, LabelLayout> = {
  'Label printer': 'roll',
  'A4 sheet': 'sheet',
}
const SYMBOLOGIES: Record<string, LabelSymbology> = {
  Barcode: 'code128',
  'QR code': 'qr',
}
const MAX_LABELS = 500

/** Why a SKU can't be printed as the chosen symbol, or null when it can. */
export function labelProblem(
  sku: string,
  symbology: LabelSymbology,
): string | null {
  if (symbology === 'qr') return null
  try {
    code128Values(sku)
    return null
  } catch (error) {
    return error instanceof BarcodeTextError ? error.message : String(error)
  }
}

function toContent(item: LabelItem & { sku: string }): LabelContent {
  return { name: item.name, code: item.sku, detail: item.detail }
}

/**
 * Prints barcode or QR labels carrying each item's SKU — the code the invoice
 * form's "Scan item" box looks items up by. Items without a SKU can be given
 * a generated one first.
 */
export function PrintLabelsDialog({
  items,
  onOpenChange,
  title,
  skuPrefix,
  saveSku,
}: PrintLabelsDialogProps) {
  return (
    <Dialog open={items !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {items && (
          <PrintLabelsBody
            // A fresh body per opening, so generated SKUs and choices from a
            // previous item don't carry over.
            key={items.map((item) => item.id).join(',')}
            items={items}
            title={title}
            skuPrefix={skuPrefix}
            saveSku={saveSku}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function PrintLabelsBody({
  items: initialItems,
  title,
  skuPrefix,
  saveSku,
  onDone,
}: {
  items: LabelItem[]
  title: string
  skuPrefix: string
  saveSku?: (item: LabelItem, sku: string) => Promise<void>
  onDone: () => void
}) {
  const [items, setItems] = useState(initialItems)
  const [layoutLabel, setLayoutLabel] = useState('Label printer')
  const [symbologyLabel, setSymbologyLabel] = useState('Barcode')
  const [copies, setCopies] = useState<number | ''>(1)
  const [generating, setGenerating] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [preview, setPreview] = useState('')

  const layout = LAYOUTS[layoutLabel]
  const symbology = SYMBOLOGIES[symbologyLabel]

  const missing = items.filter((item) => !item.sku)
  const problems = items.flatMap((item) => {
    const problem = item.sku ? labelProblem(item.sku, symbology) : null
    return problem ? [{ item, problem }] : []
  })
  const printable = useMemo(
    () =>
      items.filter(
        (item): item is LabelItem & { sku: string } =>
          !!item.sku && labelProblem(item.sku, symbology) === null,
      ),
    [items, symbology],
  )
  const copyCount = typeof copies === 'number' ? copies : 0
  const total = printable.length * copyCount
  const tooMany = total > MAX_LABELS

  const first = printable.at(0)
  useEffect(() => {
    let current = true
    if (!first) {
      setPreview('')
      return
    }
    void labelSheetHtml([toContent(first)], { layout, symbology }).then(
      (html) => {
        if (current) setPreview(html)
      },
    )
    return () => {
      current = false
    }
  }, [first, layout, symbology])

  async function generate() {
    if (!saveSku) return
    setGenerating(true)
    try {
      for (const item of missing) {
        const sku = await assignGeneratedSku(skuPrefix, (candidate) =>
          saveSku(item, candidate),
        )
        setItems((current) =>
          current.map((row) => (row.id === item.id ? { ...row, sku } : row)),
        )
      }
      toast.success(
        missing.length === 1
          ? 'SKU generated and saved.'
          : `${missing.length} SKUs generated and saved.`,
      )
    } catch {
      toast.error('Could not save a generated SKU. Please try again.')
    } finally {
      setGenerating(false)
    }
  }

  async function print() {
    if (printable.length === 0 || copyCount < 1 || tooMany) return
    setPrinting(true)
    const labels = repeatLabels(printable.map(toContent), copyCount)
    try {
      // A loader, not a finished string: on iOS the print tab has to open
      // inside this click, before anything is awaited.
      await printHtmlDocument(
        () => labelSheetHtml(labels, { layout, symbology }),
        'labels',
      )
      onDone()
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Could not print the labels. Please try again.',
      )
    } finally {
      setPrinting(false)
    }
  }

  const { width, height } = LABEL_SIZES[layout]

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Each label carries the SKU, which the invoice form&apos;s Scan item
          box reads.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        {missing.length > 0 && (
          <div
            role="status"
            className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm"
          >
            <p>
              {missing.length === 1 && items.length === 1
                ? 'This item has no SKU yet, so there is nothing to put in a barcode.'
                : `${missing.length} of ${items.length} ${missing.length === 1 ? 'has' : 'have'} no SKU yet and won't get a label.`}
            </p>
            {saveSku ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={generating}
                onClick={() => void generate()}
              >
                {generating ? (
                  <Loader2Icon className="size-4 animate-spin" />
                ) : (
                  <WandSparklesIcon className="size-4" />
                )}
                {missing.length === 1 ? 'Generate SKU' : 'Generate SKUs'}
              </Button>
            ) : (
              <p className="text-muted-foreground">
                Ask someone who can edit items to add one.
              </p>
            )}
          </div>
        )}

        {problems.map(({ item, problem }) => (
          <p key={item.id} role="alert" className="text-sm text-destructive">
            {item.name} ({item.sku}): {problem} Or print a QR code instead.
          </p>
        ))}

        <div className="space-y-1.5">
          <Label>Printer</Label>
          <SegmentedOptions
            ariaLabel="Printer"
            options={Object.keys(LAYOUTS)}
            value={layoutLabel}
            onChange={setLayoutLabel}
          />
          <p className="text-xs text-muted-foreground">
            {layout === 'roll'
              ? `One ${width} × ${height} mm label per page.`
              : `A4 sticker sheets, 24 labels of ${width} × ${height} mm.`}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label>Code</Label>
          <SegmentedOptions
            ariaLabel="Code"
            options={Object.keys(SYMBOLOGIES)}
            value={symbologyLabel}
            onChange={setSymbologyLabel}
          />
          <p className="text-xs text-muted-foreground">
            {symbology === 'code128'
              ? 'Works with every barcode scanner and the camera.'
              : 'Smaller; needs a 2D scanner or the camera.'}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="label-copies">
            {printable.length > 1 ? 'Copies of each' : 'Copies'}
          </Label>
          <Input
            id="label-copies"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_LABELS}
            value={copies}
            onChange={(event) =>
              setCopies(
                event.target.value === ''
                  ? ''
                  : Math.max(0, Math.floor(Number(event.target.value))),
              )
            }
            className="w-28"
          />
          {tooMany && (
            <p role="alert" className="text-xs text-destructive">
              Print at most {MAX_LABELS} labels at a time.
            </p>
          )}
        </div>

        {preview && (
          <div className="space-y-1.5">
            <Label>Preview</Label>
            <iframe
              title="Label preview"
              srcDoc={preview}
              className={cn(
                'w-full rounded-md border border-border bg-muted',
                // Tall enough for one label at real size and no more.
                layout === 'roll' ? 'h-32' : 'h-48',
              )}
            />
          </div>
        )}
      </div>

      <DialogFooter>
        <Button
          type="button"
          disabled={
            printing || printable.length === 0 || copyCount < 1 || tooMany
          }
          onClick={() => void print()}
        >
          {printing ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <PrinterIcon className="size-4" />
          )}
          {total === 1 ? 'Print 1 label' : `Print ${total} labels`}
        </Button>
      </DialogFooter>
    </>
  )
}
