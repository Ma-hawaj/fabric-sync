import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { EditMaterialDialog } from './edit-material-dialog'
import { apiGetMock } from '@/lib/list-fixtures'
import type { Material } from '../types/inventory'

const { patch, get } = vi.hoisted(() => ({ patch: vi.fn(), get: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: { patch, get },
  ApiError: class ApiError extends Error {},
}))
const material: Material = {
  id: 'm1',
  name: 'Cotton',
  sku: null,
  unit: 'meters',
  familyId: null,
  family: null,
  priceOverridden: false,
  lowStock: false,
  locations: [],
  juniorPrice: 10,
  normalPrice: 20,
  largePrice: 30,
}

const FAMILY = {
  id: 'fam-1',
  name: 'Zabrjad',
  juniorPrice: 14,
  normalPrice: 20,
  largePrice: 22,
  colourCount: 2,
  overrideCount: 0,
  totalQuantity: 10,
}

function renderForm(edited: Material = material) {
  const client = new QueryClient()
  get.mockImplementation(apiGetMock({ '/material-families': [FAMILY] }))
  patch.mockReset()
  patch.mockResolvedValue({ data: material })
  const onOpenChange = vi.fn()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <EditMaterialDialog material={edited} onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  )
  return { invalidate, onOpenChange }
}

describe('edit material dialog', () => {
  it('saves all three prices through the material endpoint and refreshes pricing caches', async () => {
    const { invalidate, onOpenChange } = renderForm()
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Linen' },
    })
    fireEvent.change(screen.getByLabelText('Normal price'), {
      target: { value: '25.5' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Material' }))
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('/materials/m1', {
        name: 'Linen',
        sku: null,
        familyId: null,
        unit: 'meters',
        juniorPrice: 10,
        normalPrice: 25.5,
        largePrice: 30,
      }),
    )
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['materials'] }),
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
  it('lets a family colour drop its own price to follow the family again', async () => {
    renderForm({
      ...material,
      familyId: 'fam-1',
      family: 'Zabrjad',
      priceOverridden: true,
      lowStock: false,
      normalPrice: 25,
    })
    expect(await screen.findByText('14.00 · 20.00 · 22.00')).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('Family').value).toBe(
        'Zabrjad',
      ),
    )
    expect(screen.getByLabelText<HTMLInputElement>('Normal price').value).toBe(
      '25',
    )
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Give this colour its own price' }),
    )
    expect(screen.queryByLabelText('Normal price')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save Material' }))
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('/materials/m1', {
        name: 'Cotton',
        sku: null,
        familyId: 'fam-1',
        unit: 'meters',
        juniorPrice: null,
        normalPrice: null,
        largePrice: null,
      }),
    )
  })
  it('keeps edits open after a failed save', async () => {
    const { onOpenChange } = renderForm()
    patch.mockRejectedValue(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Save Material' }))
    await waitFor(() => expect(patch).toHaveBeenCalled())
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Save Material' })
          .hasAttribute('disabled'),
      ).toBe(false),
    )
    expect(onOpenChange).not.toHaveBeenCalled()
  })
  it('blocks negative prices before writing to the catalog', async () => {
    renderForm()
    fireEvent.change(screen.getByLabelText('Junior price'), {
      target: { value: '-1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Material' }))
    await screen.findByText(
      'Enter a nonnegative price with at most two decimal places.',
    )
    expect(patch).not.toHaveBeenCalled()
  })
})
