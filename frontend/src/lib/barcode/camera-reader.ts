import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader'
import type { ReaderOptions } from 'zxing-wasm/reader'
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'

// Served with the app. The library's default is a public CDN.
prepareZXingModule({ overrides: { locateFile: () => wasmUrl } })

/** What our labels print, plus the codes manufacturers put on products. */
const OPTIONS: ReaderOptions = {
  formats: ['Code128', 'Code39', 'EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'QRCode'],
  tryHarder: true,
  maxNumberOfSymbols: 1,
}

/** The part of a frame the dialog's target box covers, and a little more. */
const TARGET = { width: 0.62, height: 0.6 }
const MAX_ENLARGED_WIDTH = 1600
const ATTEMPT_DELAY_MS = 60

/** The text of the code in a picture, or null when none can be read. */
export async function readCode(image: ImageData): Promise<string | null> {
  const results = await readBarcodes(image, OPTIONS)
  return results.find((result) => result.isValid && result.text)?.text ?? null
}

/**
 * Bring back the edges a soft-focused camera smears, by exaggerating each
 * pixel's difference from the average of those around it. The result is grey.
 */
export function sharpen(image: ImageData, radius = 4, amount = 3) {
  const { data, width, height } = image
  const grey = new Float32Array(width * height)
  for (let i = 0; i < grey.length; i += 1) {
    grey[i] =
      0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2]
  }
  const across = blurLines(grey, height, width, width, 1, radius)
  const blurred = blurLines(across, width, height, 1, width, radius)
  for (let i = 0; i < grey.length; i += 1) {
    const value = grey[i] + amount * (grey[i] - blurred[i])
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = value
  }
}

/** Average each pixel with its neighbours along one direction. */
function blurLines(
  source: Float32Array,
  lines: number,
  length: number,
  lineStep: number,
  step: number,
  radius: number,
): Float32Array {
  const result = new Float32Array(source.length)
  const size = 2 * radius + 1
  for (let line = 0; line < lines; line += 1) {
    const start = line * lineStep
    const at = (i: number) =>
      source[start + Math.min(length - 1, Math.max(0, i)) * step]
    let sum = 0
    for (let i = -radius; i <= radius; i += 1) sum += at(i)
    for (let i = 0; i < length; i += 1) {
      result[start + i * step] = sum / size
      sum += at(i + radius + 1) - at(i - radius)
    }
  }
  return result
}

/**
 * Three looks at the picture, taken in turn. The whole frame finds a code
 * anywhere; the target box enlarged finds narrow bars; sharpened as well, it
 * finds the ones a camera with fixed focus blurs, as most laptops' do.
 */
const LOOKS = ['whole', 'enlarged', 'sharpened'] as const
type Look = (typeof LOOKS)[number]

function grab(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  look: Look,
): ImageData | null {
  const { videoWidth, videoHeight } = video
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context || !videoWidth || !videoHeight) return null

  const whole = look === 'whole'
  const width = Math.round(videoWidth * (whole ? 1 : TARGET.width))
  const height = Math.round(videoHeight * (whole ? 1 : TARGET.height))
  const scale = whole ? 1 : Math.min(2, MAX_ENLARGED_WIDTH / width)
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  context.imageSmoothingQuality = 'high'
  context.drawImage(
    video,
    (videoWidth - width) / 2,
    (videoHeight - height) / 2,
    width,
    height,
    0,
    0,
    canvas.width,
    canvas.height,
  )
  const image = context.getImageData(0, 0, canvas.width, canvas.height)
  if (look === 'sharpened') sharpen(image)
  return image
}

/**
 * Watch a playing video until a code is read, then report it once. Returns a
 * function that stops watching.
 */
export function watchForCode(
  video: HTMLVideoElement,
  onCode: (code: string) => void,
  onError: (error: unknown) => void,
): () => void {
  const canvas = document.createElement('canvas')
  let stopped = false
  let timer = 0
  let attempt = 0

  const next = async () => {
    try {
      const image = grab(video, canvas, LOOKS[attempt % LOOKS.length])
      attempt += 1
      const code = image && (await readCode(image))
      if (stopped) return
      if (code) {
        stopped = true
        onCode(code)
        return
      }
      timer = window.setTimeout(() => void next(), ATTEMPT_DELAY_MS)
    } catch (error) {
      if (!stopped) onError(error)
    }
  }
  void next()

  return () => {
    stopped = true
    window.clearTimeout(timer)
  }
}
