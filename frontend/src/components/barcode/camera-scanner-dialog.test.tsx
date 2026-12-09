import { describe, expect, it } from 'vitest'
import { cameraErrorMessage } from './camera-scanner-dialog'

describe('cameraErrorMessage', () => {
  it('explains a blocked camera', () => {
    expect(
      cameraErrorMessage(new DOMException('denied', 'NotAllowedError')),
    ).toMatch(/blocked/i)
  })

  it('explains a missing or busy camera', () => {
    expect(
      cameraErrorMessage(new DOMException('none', 'NotFoundError')),
    ).toMatch(/no camera/i)
    expect(
      cameraErrorMessage(new DOMException('busy', 'NotReadableError')),
    ).toMatch(/another app/i)
  })

  it('falls back to the scanner or typing', () => {
    expect(cameraErrorMessage(new Error('boom'))).toMatch(/type the code/i)
  })
})
