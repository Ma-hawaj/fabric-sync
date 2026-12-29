import { useEffect, useRef, useState } from 'react'
import { Loader2Icon } from 'lucide-react'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface CameraScannerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called once with the decoded text; the dialog closes itself after. */
  onDetected: (code: string) => void
  title?: string
  description?: string
}

type CameraState =
  | { status: 'starting' }
  | { status: 'scanning' }
  | { status: 'error'; message: string }

/** How long to look before suggesting what to change. */
const SLOW_AFTER_MS = 6000

/** Turn a getUserMedia failure into something staff can act on. */
export function cameraErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access was blocked. Allow the camera for this site in the browser settings, then try again.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No camera was found on this device.'
  }
  if (name === 'NotReadableError') {
    return 'The camera is being used by another app. Close it and try again.'
  }
  return 'Could not start the camera. Use a barcode scanner or type the code instead.'
}

/**
 * Reads a barcode or QR code through the device camera, preferring the
 * rear-facing one on phones and tablets.
 *
 * The decoder is imported only when the dialog opens so the invoice form
 * doesn't carry it for staff who use a handheld scanner. Browsers expose the
 * camera only on HTTPS (or localhost), which is checked up front.
 */
export function CameraScannerDialog({
  open,
  onOpenChange,
  onDetected,
  title = 'Scan with camera',
  description = 'Fill the box with the barcode or QR code and hold it steady.',
}: CameraScannerDialogProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [state, setState] = useState<CameraState>({ status: 'starting' })
  const [slow, setSlow] = useState(false)
  // Kept in a ref so a re-rendered parent doesn't restart the camera.
  const onDetectedRef = useRef(onDetected)
  onDetectedRef.current = onDetected
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    if (!open) return
    setState({ status: 'starting' })
    setSlow(false)

    // Typed as always present, but browsers leave it undefined off HTTPS.
    const media = navigator.mediaDevices as MediaDevices | undefined
    if (!window.isSecureContext || !media) {
      setState({
        status: 'error',
        message:
          'The camera is only available when the app is opened over HTTPS.',
      })
      return
    }

    // Read through a function so TypeScript doesn't narrow it across awaits:
    // the cleanup can flip it while the camera is starting.
    const run = { cancelled: false }
    const cancelled = () => run.cancelled
    let stream: MediaStream | null = null
    let stopWatching: (() => void) | null = null
    let slowTimer = 0
    const stopCamera = () => {
      window.clearTimeout(slowTimer)
      stopWatching?.()
      stream?.getTracks().forEach((track) => track.stop())
    }
    const fail = (error: unknown) => {
      if (cancelled()) return
      stopCamera()
      setState({ status: 'error', message: cameraErrorMessage(error) })
    }

    let frame = 0
    let attempts = 0
    // The <video> mounts with the dialog's portal, which can land a frame or
    // two after `open`.
    const start = async () => {
      const video = videoRef.current
      if (!video) {
        attempts += 1
        if (attempts < 30 && !cancelled()) {
          frame = window.requestAnimationFrame(() => void start())
        }
        return
      }
      try {
        // The decoder loads while the camera starts.
        const decoder = import('@/lib/barcode/camera-reader')
        // Reported below, unless the camera fails first.
        decoder.catch(() => {})
        stream = await media.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            // Browsers default to 640 × 480, too coarse for narrow bars.
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        })
        if (cancelled()) {
          stopCamera()
          return
        }
        video.srcObject = stream
        await video.play()
        const { watchForCode } = await decoder
        if (cancelled()) return
        stopWatching = watchForCode(
          video,
          (code) => {
            stopCamera()
            onDetectedRef.current(code)
            onOpenChangeRef.current(false)
          },
          fail,
        )
        setState({ status: 'scanning' })
        slowTimer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS)
      } catch (error) {
        fail(error)
      }
    }

    void start()
    return () => {
      run.cancelled = true
      window.cancelAnimationFrame(frame)
      stopCamera()
    }
  }, [open])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {state.status === 'error' ? (
          <p role="alert" className="text-sm text-destructive">
            {state.message}
          </p>
        ) : (
          <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-black">
            <video
              ref={videoRef}
              className="size-full object-cover"
              muted
              playsInline
              aria-label="Camera preview"
            />
            {/* A target box: decoding uses the whole frame, but people aim better with one. */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-[12%] inset-y-[25%] rounded-md border-2 border-white/80"
            />
            {state.status === 'starting' && (
              <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white">
                <Loader2Icon className="size-4 animate-spin" />
                Starting camera...
              </div>
            )}
          </div>
        )}
        {state.status === 'scanning' && slow && (
          <p role="status" className="text-sm text-muted-foreground">
            Still looking. If the picture is blurry, move the label a little
            further away, and avoid glare. QR codes are easier for a camera to
            read than barcodes. You can also close this and type the SKU.
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
