import { useRef, useState } from 'react'
import { CameraIcon, Loader2Icon, ScanBarcodeIcon } from 'lucide-react'
import { toast } from 'sonner'

import { CameraScannerDialog } from '@/components/barcode/camera-scanner-dialog'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { Label } from '@/components/ui/label'
import { lookupScannedCode, normalizeScannedCode } from '../../lib/scan-lookup'
import type { ScanMatch } from '../../lib/scan-lookup'

type FoundMatch = Extract<ScanMatch, { kind: 'product' | 'material' }>

/** Where a scanned fabric goes: cut for a thobe, or sold by length as it is. */
export type FabricScanTarget = 'order' | 'sale'

const FABRIC_TARGETS: Record<FabricScanTarget, string> = {
  order: 'Tailoring order',
  sale: 'Fabric only',
}

interface ScanBarProps {
  /** Puts the matched item on the invoice. */
  onMatch: (match: FoundMatch, fabricTarget: FabricScanTarget) => void
  disabled?: boolean
  /** Swapped in by tests; defaults to the product/material SKU lookup. */
  lookup?: (code: string) => Promise<ScanMatch>
}

/**
 * Adds products and fabrics by barcode or QR code. A handheld scanner types
 * the code into the box and presses Enter, which is all it needs to work;
 * the camera button reads codes on a phone or tablet instead.
 *
 * The box sits outside the invoice `<form>` and Enter is swallowed anyway,
 * so a scan can never submit the invoice.
 */
export function ScanBar({
  onMatch,
  disabled = false,
  lookup = lookupScannedCode,
}: ScanBarProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(0)
  const [fabricTarget, setFabricTarget] = useState<FabricScanTarget>('order')
  const [cameraOpen, setCameraOpen] = useState(false)

  async function resolve(raw: string) {
    const scanned = normalizeScannedCode(raw)
    if (!scanned) return
    setPending((count) => count + 1)
    try {
      const match = await lookup(scanned)
      if (match.kind === 'none') {
        toast.error(`No product or fabric has the code "${scanned}".`)
      } else if (match.kind === 'ambiguous') {
        toast.error(
          `More than one item has the code "${scanned}". Give each one its own SKU, then scan again.`,
        )
      } else {
        onMatch(match, fabricTarget)
      }
    } catch {
      toast.error(`Could not look up "${scanned}". Please try again.`)
    } finally {
      setPending((count) => count - 1)
    }
  }

  return (
    <div className="space-y-2 rounded-xl border border-border/60 bg-card p-4">
      <Label htmlFor="invoice-scan">Scan item</Label>
      <InputGroup>
        <InputGroupAddon>
          {pending > 0 ? (
            <Loader2Icon className="animate-spin" />
          ) : (
            <ScanBarcodeIcon />
          )}
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          id="invoice-scan"
          value={code}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          placeholder="Scan a barcode or type a SKU, then press Enter"
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            const value = event.currentTarget.value
            // Cleared straight away so the next scan starts on an empty box
            // even while this one is still being looked up.
            setCode('')
            void resolve(value)
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            variant="ghost"
            disabled={disabled}
            aria-label="Scan with camera"
            title="Scan with camera"
            onClick={() => setCameraOpen(true)}
          >
            <CameraIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-xs font-medium">Use scanned fabric for</span>
        <SegmentedOptions
          ariaLabel="Use scanned fabric for"
          options={Object.values(FABRIC_TARGETS)}
          value={FABRIC_TARGETS[fabricTarget]}
          onChange={(label) => {
            setFabricTarget(label === FABRIC_TARGETS.sale ? 'sale' : 'order')
            // Back to the box, or the next scan would press this button.
            inputRef.current?.focus()
          }}
        />
        <p className="basis-full text-xs text-muted-foreground">
          {fabricTarget === 'order'
            ? 'Fabric goes on the open order, or a new order if that one already has its fabric.'
            : 'Fabric is sold by length, without a tailoring order.'}{' '}
          Scanning a product again adds another unit.
        </p>
      </div>
      <CameraScannerDialog
        open={cameraOpen}
        onOpenChange={(open) => {
          setCameraOpen(open)
          if (!open) inputRef.current?.focus()
        }}
        onDetected={(scanned) => void resolve(scanned)}
      />
    </div>
  )
}
