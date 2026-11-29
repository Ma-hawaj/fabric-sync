// How long to wait for the print dialog before tearing the iframe down, when
// the browser gives us no afterprint event to go on (Safari doesn't fire one
// for an iframe). Removing the frame while the dialog is still open cancels
// the print, so this errs long — an orphaned hidden iframe costs nothing.
const TEARDOWN_FALLBACK_MS = 60_000

/**
 * Prints a self-contained HTML document by the fastest path available: written
 * into an offscreen, page-sized iframe and printed from there.
 *
 * The HTML is fetched by whatever called this and written into the frame via
 * `srcdoc` rather than navigated to, for two reasons: the app's own page —
 * sidebar, toolbars and all — never enters the print output, and the fetch can
 * carry an Authorization header. A plain `<iframe src>` could not.
 *
 * Resolves once the print dialog has been opened, not once the user has
 * finished with it — the browser gives no way to tell whether they saved a PDF
 * or cancelled.
 */
export async function printHtmlDocument(
  html: string,
  label: string,
): Promise<void> {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  // A zero-sized frame gives its document a zero-width layout viewport: the
  // whole sheet then lays out narrow and prints clipped on the right. Keep the
  // frame offscreen at A4 size instead, so the document gets a real viewport
  // to lay out against while nothing is visible on the app page.
  frame.style.position = 'fixed'
  frame.style.left = '-10000px'
  frame.style.top = '0'
  frame.style.width = '210mm'
  frame.style.height = '297mm'
  frame.style.border = '0'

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
    const printView = view as Window & { documentPrintReady?: Promise<void> }
    await view.document.fonts.ready
    await Promise.all(
      Array.from(view.document.images, (image) =>
        image.decode().catch(() => undefined),
      ),
    )
    await printView.documentPrintReady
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
