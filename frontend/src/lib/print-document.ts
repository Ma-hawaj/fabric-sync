// How long to wait for the print dialog before tearing the iframe down, when
// the browser gives us no afterprint event to go on (Safari doesn't fire one
// for an iframe). Removing the frame while the dialog is still open cancels
// the print, so this errs long — an orphaned hidden iframe costs nothing.
const TEARDOWN_FALLBACK_MS = 60_000

/**
 * The HTML to print: either the document itself, or a function that fetches
 * it. Pass a loader (not an already-started promise) when the HTML still has to
 * be fetched, so the iOS path below can open its tab inside the click's user
 * gesture, before the first `await`.
 */
export type PrintSource = string | (() => Promise<string>)

/**
 * iOS and iPadOS Safari print the top-level page when `print()` is called on an
 * iframe's window, so the hidden-frame path below prints the app instead of
 * the document there. iPadOS reports itself as a Mac, hence the touch check.
 */
export function isIosWebKit(nav: Navigator = navigator): boolean {
  return (
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
  )
}

/**
 * Prints a self-contained HTML document.
 *
 * Everywhere but iOS it is written into a hidden iframe via `srcdoc` and
 * printed from there, for two reasons: the app's own page — sidebar, toolbars
 * and all — never enters the print output, and the HTML can be fetched with an
 * Authorization header, which a plain `<iframe src>` could not carry.
 *
 * On iOS the document is opened in a tab of its own instead (see
 * `printInNewWindow`). Call this synchronously from the click handler so that
 * tab is opened within the user gesture.
 *
 * Resolves once the print dialog has been opened, not once the user has
 * finished with it — the browser gives no way to tell whether they saved a PDF
 * or cancelled.
 */
export async function printHtmlDocument(
  source: PrintSource,
  label: string,
): Promise<void> {
  if (isIosWebKit()) return printInNewWindow(source, label)
  const html = typeof source === 'string' ? source : await source()
  return printInHiddenFrame(html, label)
}

/** Waits for the same readiness the templates need before printing. */
async function documentReady(view: Window): Promise<void> {
  const printView = view as Window & { documentPrintReady?: Promise<void> }
  await view.document.fonts.ready
  await Promise.all(
    Array.from(view.document.images, (image) =>
      image.decode().catch(() => undefined),
    ),
  )
  await printView.documentPrintReady
}

/**
 * The iOS path. The tab is opened before anything is awaited — a popup opened
 * after a fetch is no longer inside the user gesture and Safari blocks it —
 * then the fetched HTML is written into it and printed from its own window,
 * which iOS does honour. The tab stays open on the document afterwards, so it
 * can be printed or shared again; the user closes it like any other tab.
 */
async function printInNewWindow(
  source: PrintSource,
  label: string,
): Promise<void> {
  const view = window.open('', '_blank')
  if (!view) {
    throw new Error(
      `Could not open the ${label} document. Allow pop-ups for this site and try again.`,
    )
  }

  try {
    view.document.title = `Preparing the ${label}…`
    const html = typeof source === 'string' ? source : await source()
    view.document.open()
    view.document.write(html)
    view.document.close()
    await documentReady(view)
  } catch (error) {
    view.close()
    throw error
  }

  view.focus()
  view.print()
}

async function printInHiddenFrame(html: string, label: string): Promise<void> {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.position = 'fixed'
  frame.style.right = '0'
  frame.style.bottom = '0'
  frame.style.width = '0'
  frame.style.height = '0'
  frame.style.border = '0'
  frame.style.visibility = 'hidden'

  const loaded = new Promise<void>((resolve) => {
    frame.addEventListener('load', () => resolve(), { once: true })
  })

  // srcdoc rather than a blob URL: the documents are entirely self-contained,
  // so they need no origin of their own to resolve anything against, and there
  // is no object URL left to revoke.
  frame.srcdoc = html
  document.body.appendChild(frame)

  await loaded

  const view = frame.contentWindow
  if (!view) {
    frame.remove()
    throw new Error(`Could not open the ${label} document for printing.`)
  }

  // The templates fit the complete sheet after their fonts and images load.
  // Older disk overrides need only the normal resource readiness checks.
  try {
    await documentReady(view)
  } catch (error) {
    frame.remove()
    throw error
  }

  let removed = false
  const remove = () => {
    if (removed) return
    removed = true
    frame.remove()
  }

  view.addEventListener('afterprint', remove, { once: true })
  window.setTimeout(remove, TEARDOWN_FALLBACK_MS)

  view.focus()
  view.print()
}
