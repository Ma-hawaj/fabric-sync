import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { assignGeneratedSku, generateSku } from './generate-sku'

describe('generateSku', () => {
  it('is the prefix and eight digits', () => {
    expect(generateSku('P')).toMatch(/^P\d{8}$/)
    expect(generateSku('F', () => '00000042')).toBe('F00000042')
  })
})

describe('assignGeneratedSku', () => {
  it('tries a new code when the last one is taken', async () => {
    const codes = ['11111111', '22222222']
    const save = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('taken', 409))
      .mockResolvedValueOnce(undefined)

    await expect(
      assignGeneratedSku('P', save, () => codes.shift() ?? ''),
    ).resolves.toBe('P22222222')
    expect(save.mock.calls).toEqual([['P11111111'], ['P22222222']])
  })

  it('gives up after five clashes', async () => {
    const save = vi.fn().mockRejectedValue(new ApiError('taken', 409))

    await expect(assignGeneratedSku('P', save)).rejects.toThrow('taken')
    expect(save).toHaveBeenCalledTimes(5)
  })

  it('does not retry other failures', async () => {
    const save = vi.fn().mockRejectedValue(new ApiError('forbidden', 403))

    await expect(assignGeneratedSku('P', save)).rejects.toThrow('forbidden')
    expect(save).toHaveBeenCalledTimes(1)
  })
})
