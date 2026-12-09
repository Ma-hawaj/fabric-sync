import { describe, expect, it } from 'vitest'
import { designOptionFormSchema } from './design-option-schema'
import { createEmptyDesignOptionForm } from '../types/design-option-form'
import type { DesignOptionFormValues } from '../types/design-option-form'

function values(
  overrides: Partial<DesignOptionFormValues>,
): DesignOptionFormValues {
  return { ...createEmptyDesignOptionForm(), ...overrides }
}

function firstError(input: DesignOptionFormValues) {
  const result = designOptionFormSchema.safeParse(input)
  return result.success ? null : result.error.issues[0]
}

describe('designOptionFormSchema', () => {
  it('accepts zero or positive design costs and rejects invalid money', () => {
    const input = values({ slug: 'china', label: 'China' })
    for (const cost of [0, 2.5])
      expect(designOptionFormSchema.safeParse({ ...input, cost }).success).toBe(
        true,
      )
    for (const cost of ['', -1, 0.001, Number.NaN, Number.POSITIVE_INFINITY])
      expect(designOptionFormSchema.safeParse({ ...input, cost }).success).toBe(
        false,
      )
  })

  it('accepts an ordinary option with and without an illustration', () => {
    expect(
      firstError(
        values({
          category: 'neck',
          slug: 'china',
          label: 'CHINA',
          imageDataUrl: 'data:image/webp;base64,UklGRg==',
        }),
      ),
    ).toBeNull()
    expect(
      firstError(
        values({
          category: 'emd',
          slug: '6',
          label: '6',
          imageDataUrl: null,
        }),
      ),
    ).toBeNull()
  })

  it('requires a category', () => {
    const error = firstError(
      values({
        category: '',
        slug: 'china',
        label: 'CHINA',
      }),
    )
    expect(error?.message).toMatch(/pick a design category/i)
    expect(error?.path).toEqual(['category'])
  })

  it('requires an id and a label', () => {
    const id = firstError(
      values({ category: 'neck', slug: '   ', label: 'CHINA' }),
    )
    expect(id?.message).toMatch(/enter an option id/i)
    expect(id?.path).toEqual(['slug'])

    const label = firstError(
      values({ category: 'neck', slug: 'china', label: '  ' }),
    )
    expect(label?.message).toMatch(/enter a display label/i)
    expect(label?.path).toEqual(['label'])
  })
})
