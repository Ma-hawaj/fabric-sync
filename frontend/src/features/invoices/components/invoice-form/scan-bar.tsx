import { useRef, useState } from 'react'
import {
  CameraIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  Loader2Icon,
  RulerIcon,
  ScanBarcodeIcon,
  ScissorsIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import { CameraScannerDialog } from '@/components/barcode/camera-scanner-dialog'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
import { cn } from '@/lib/utils'
import { lookupScannedCode, normalizeScannedCode } from '../../lib/scan-lookup'
import type { ScanMatch } from '../../lib/scan-lookup'

export type FoundMatch = Extract<ScanMatch, { kind: 'product' | 'material' }>

/** Where a scanned fabric goes: cut for a thobe, or sold by length as it is. */
export type FabricScanTarget = 'order' | 'sale'

/** What a scan did, shown under the box until the next one. */
export type ScanResult =
  { ok: true; item: string; detail: string } | { ok: false; message: string }

const FABRIC_TARGETS = [
  {
    value: 'order',
    label: 'Tailoring order',
    icon: ScissorsIcon,
    hint: 'Fabric goes on the open order, or starts a new one.',
  },
  {
    value: 'sale',
    label: 'Fabric only',
    icon: RulerIcon,
    hint: 'Fabric is sold by length, without an order.',
  },
] as const

interface ScanBarProps {
  /** Puts the matched item on the invoice and says what it did. */
  onMatch: (match: FoundMatch, fabricTarget: FabricScanTarget) => ScanResult
  disabled?: boolean
  /** Swapped in by tests; defaults to the product/material SKU lookup. */
  lookup?: (code: string) => Promise<ScanMatch>
}

/**
 * Adds products and fabrics by barcode or QR code. A handheld scanner types
 * the code into the box and presses Enter, which is all it needs to work;
 * the camera button reads codes on a phone or tablet instead. The bar stays
 * pinned while the form scrolls, so the next scan is always in reach.
 *
 * Enter is swallowed, so a scan can never submit the invoice around it.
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
  const [result, setResult] = useState<ScanResult | null>(null)
  const [cameraOpen, setCameraOpen] = useState(false)

  function report(next: ScanResult) {
    setResult(next)
    // A quick next scan would replace the line below, and a scan that added
    // nothing must not go unseen.
    if (!next.ok) toast.error(next.message)
  }

  async function resolve(raw: string) {
    const scanned = normalizeScannedCode(raw)
    if (!scanned) return
    setPending((count) => count + 1)
    try {
      const match = await lookup(scanned)
      if (match.kind === 'none') {
        report({
          ok: false,
          message: `No product or fabric has the code "${scanned}".`,
        })
      } else if (match.kind === 'ambiguous') {
        report({
          ok: false,
          message: `More than one item has the code "${scanned}". Give each one its own SKU, then scan again.`,
        })
      } else {
        report(onMatch(match, fabricTarget))
      }
    } catch {
      report({
        ok: false,
        message: `Could not look up "${scanned}". Please try again.`,
      })
    } finally {
      setPending((count) => count - 1)
    }
  }

  const target = FABRIC_TARGETS.find((item) => item.value === fabricTarget)

  return (
    <div
      data-slot="scan-bar"
      // Offsets the page's own padding, so nothing shows above the pinned bar.
      className="sticky -top-4 z-20 md:-top-6 space-y-2.5 rounded-xl border border-border/60 bg-card p-3 shadow-md"
    >
      <div className="flex gap-2">
        <InputGroup className="h-10">
          <InputGroupAddon>
            {pending > 0 ? (
              <Loader2Icon className="size-5 animate-spin" />
            ) : (
              <ScanBarcodeIcon className="size-5" />
            )}
          </InputGroupAddon>
          <InputGroupInput
            ref={inputRef}
            id="invoice-scan"
            aria-label="Scan item"
            className="h-full"
            value={code}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            placeholder="Scan or type a SKU"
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
        </InputGroup>
        <Button
          type="button"
          className="h-10 shrink-0 px-3"
          disabled={disabled}
          aria-label="Scan with camera"
          onClick={() => setCameraOpen(true)}
        >
          <CameraIcon className="size-4" />
          Camera
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div
          role="radiogroup"
          aria-label="Use scanned fabric for"
          className="flex w-full shrink-0 rounded-lg bg-muted p-0.5 sm:w-auto"
        >
          {FABRIC_TARGETS.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={fabricTarget === value}
              disabled={disabled}
              onClick={() => {
                setFabricTarget(value)
                setResult(null)
                // Back to the box, or the next scan would press this button.
                inputRef.current?.focus()
              }}
              className={cn(
                'flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                fabricTarget === value
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </div>
        <p
          role="status"
          className="flex min-w-0 flex-1 basis-full items-start gap-1.5 text-xs sm:basis-0"
        >
          {!result ? (
            <span className="text-muted-foreground">{target?.hint}</span>
          ) : result.ok ? (
            <>
              <CircleCheckIcon className="size-4 shrink-0 text-success" />
              <span className="min-w-0">
                <span className="font-semibold">{result.item}</span>
                <span className="text-muted-foreground">
                  {' '}
                  · {result.detail}
                </span>
              </span>
            </>
          ) : (
            <>
              <CircleAlertIcon className="size-4 shrink-0 text-destructive" />
              <span className="min-w-0 text-destructive">{result.message}</span>
            </>
          )}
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
