import { useEffect, useRef, useState } from 'react'
import { CameraOffIcon, Loader2Icon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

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
  description = 'Hold the barcode or QR code inside the frame.',
}: CameraScannerDialogProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [state, setState] = useState<CameraState>({ status: 'starting' })
  const [slow, setSlow] = useState(false)
  // Bumped by "Try again", which restarts the camera.
  const [attempt, setAttempt] = useState(0)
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
            // Felt on a phone, where the eyes are on the label.
            if ('vibrate' in navigator) navigator.vibrate(60)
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
  }, [open, attempt])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {state.status === 'error' ? (
          <div className="flex flex-col items-center gap-3 rounded-lg bg-muted px-6 py-10 text-center">
            <CameraOffIcon className="size-8 text-muted-foreground" />
            <p role="alert" className="text-sm">
              {state.message}
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAttempt((count) => count + 1)}
            >
              Try again
            </Button>
          </div>
        ) : (
          <div className="relative aspect-square overflow-hidden rounded-lg bg-black sm:aspect-[4/3]">
            <video
              ref={videoRef}
              className="size-full object-cover"
              muted
              playsInline
              aria-label="Camera preview"
            />
            {/* A target box: decoding uses the whole frame, but people aim
                better with one. The strips dim everything outside it. */}
            {state.status === 'scanning' && (
              <>
                {[
                  'inset-x-0 top-0 h-1/4',
                  'inset-x-0 bottom-0 h-1/4',
                  'inset-y-1/4 start-0 w-[12%]',
                  'inset-y-1/4 end-0 w-[12%]',
                ].map((strip) => (
                  <div
                    key={strip}
                    aria-hidden
                    className={cn(
                      'pointer-events-none absolute bg-black/45',
                      strip,
                    )}
                  />
                ))}
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-[12%] inset-y-1/4"
                >
                  {[
                    'start-0 top-0 border-s-4 border-t-4',
                    'end-0 top-0 border-e-4 border-t-4',
                    'start-0 bottom-0 border-s-4 border-b-4',
                    'end-0 bottom-0 border-e-4 border-b-4',
                  ].map((corner) => (
                    <span
                      key={corner}
                      className={cn('absolute size-8 border-white', corner)}
                    />
                  ))}
                  <span className="absolute inset-x-4 top-1/2 h-0.5 rounded-full bg-white/80 motion-safe:animate-pulse" />
                </div>
              </>
            )}
            <p
              role="status"
              className="absolute inset-x-3 bottom-3 mx-auto flex w-fit items-center gap-2 rounded-lg bg-black/70 px-3 py-1.5 text-center text-xs text-white"
            >
              {state.status === 'starting' ? (
                <>
                  <Loader2Icon className="size-3.5 animate-spin" />
                  Starting camera...
                </>
              ) : slow ? (
                'Still looking. Move the label a little further away and avoid glare, or close this and type the SKU.'
              ) : (
                'Looking for a code...'
              )}
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
