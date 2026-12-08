import { afterEach, expect, it, vi } from 'vitest'
import { isIosWebKit, printHtmlDocument } from './print-document'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

it('waits for fonts, images and page fitting before opening print', async () => {
  vi.useFakeTimers()
  const fonts = deferred()
  const image = deferred()
  const fitting = deferred()
  const print = vi.fn()
  vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue(
    {
      document: {
        fonts: { ready: fonts.promise },
        images: [{ decode: () => image.promise }],
      },
      documentPrintReady: fitting.promise,
      addEventListener: vi.fn(),
      focus: vi.fn(),
      print,
    } as unknown as Window,
  )

  const printing = printHtmlDocument('<html>Complete order</html>', 'order')
  document.querySelector('iframe')!.dispatchEvent(new Event('load'))
  await vi.advanceTimersByTimeAsync(0)
  expect(print).not.toHaveBeenCalled()
  fonts.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(print).not.toHaveBeenCalled()
  image.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(print).not.toHaveBeenCalled()
  fitting.resolve()
  await printing
  expect(print).toHaveBeenCalledOnce()
})

it('removes the frame if page preparation fails', async () => {
  const print = vi.fn()
  vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue(
    {
      document: { fonts: { ready: Promise.resolve() }, images: [] },
      documentPrintReady: Promise.reject(
        new Error('Could not prepare the page'),
      ),
      print,
    } as unknown as Window,
  )

  const printing = printHtmlDocument('<html>Repair</html>', 'repair')
  const failure = expect(printing).rejects.toThrow('Could not prepare the page')
  document.querySelector('iframe')!.dispatchEvent(new Event('load'))
  await failure
  expect(document.querySelector('iframe')).toBeNull()
  expect(print).not.toHaveBeenCalled()
})

function stubIos() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
  )
}

it('detects iPadOS, which reports itself as a Mac', () => {
  expect(
    isIosWebKit({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    } as Navigator),
  ).toBe(true)
  expect(
    isIosWebKit({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    } as Navigator),
  ).toBe(false)
})

it('on iOS, opens the tab before fetching and prints the document from it', async () => {
  stubIos()
  const write = vi.fn()
  const print = vi.fn()
  const view = {
    document: {
      title: '',
      open: vi.fn(),
      write,
      close: vi.fn(),
      fonts: { ready: Promise.resolve() },
      images: [],
    },
    focus: vi.fn(),
    close: vi.fn(),
    print,
  } as unknown as Window
  const open = vi.spyOn(window, 'open').mockReturnValue(view)
  const html = deferred()

  const printing = printHtmlDocument(async () => {
    await html.promise
    return '<html>Order</html>'
  }, 'order')
  // Opened synchronously, inside the click's user gesture.
  expect(open).toHaveBeenCalledOnce()
  html.resolve()
  await printing

  expect(write).toHaveBeenCalledWith('<html>Order</html>')
  expect(print).toHaveBeenCalledOnce()
  expect(document.querySelector('iframe')).toBeNull()
})

it('on iOS, closes the tab if the document cannot be fetched', async () => {
  stubIos()
  const close = vi.fn()
  vi.spyOn(window, 'open').mockReturnValue({
    document: { title: '' },
    close,
  } as unknown as Window)

  await expect(
    printHtmlDocument(() => Promise.reject(new Error('offline')), 'repair'),
  ).rejects.toThrow('offline')
  expect(close).toHaveBeenCalledOnce()
})

it('on iOS, reports a blocked pop-up', async () => {
  stubIos()
  vi.spyOn(window, 'open').mockReturnValue(null)
  await expect(printHtmlDocument('<html></html>', 'order')).rejects.toThrow(
    /allow pop-ups/i,
  )
})
