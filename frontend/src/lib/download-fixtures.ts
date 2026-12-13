import { onTestFinished, vi } from 'vitest'

/**
 * Captures what `downloadBlob` saves instead of letting jsdom navigate: the
 * blobs handed to `URL.createObjectURL` and the file names clicked. Call it
 * inside a test; everything it replaces is put back when that test finishes,
 * whether or not it passed, so a failed assertion can't leave anchor clicks
 * mocked out for the tests after it.
 */
export function captureDownloads() {
  const blobs: Blob[] = []
  const filenames: string[] = []

  // jsdom has no object URLs, so these are added rather than spied on.
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob)
    return `blob:download-${blobs.length}`
  })
  URL.revokeObjectURL = vi.fn()
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function (this: HTMLAnchorElement) {
      filenames.push(this.download)
    })

  onTestFinished(() => {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    click.mockRestore()
  })

  return { blobs, filenames, click }
}
