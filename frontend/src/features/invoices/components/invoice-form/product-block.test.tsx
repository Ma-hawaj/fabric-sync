import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiGetMock } from '@/lib/list-fixtures'
import type { Location } from '@/features/locations/types/location'
import type { Product } from '@/features/products/types/product'
import {
  createEmptyInvoiceForm,
  createEmptyProductLine,
} from '../../types/invoice-form'
import type { InvoiceProductDraft } from '../../types/invoice-form'
import { ProductBlock, productPickerOption } from './product-block'
import { soldFromOption } from './sold-from-field'

function product(id: string, name: string, stock: number[]): Product {
  return {
    id,
    name,
    sku: null,
    unitPrice: 5,
    familyId: null,
    familyName: null,
    priceOverridden: true,
    isActive: true,
    lowStock: false,
    locations: stock.map((quantity, index) => ({
      locationId: `store-${index + 1}`,
      location: `Store ${index + 1}`,
      quantity,
    })),
  }
}
const CAP = product('cap', 'Cap', [3, 0])
const MUSK = product('musk', 'Musk', [0, 7])
const LOCATIONS = [1, 2].map((n) => ({
  id: `store-${n}`,
  name: `Store ${n}`,
  isActive: true,
  holdsStock: true,
})) as Location[]

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: { get: apiGet },
  ApiError: class ApiError extends Error {},
}))

beforeEach(() => {
  apiGet.mockImplementation(
    apiGetMock({ '/products': [CAP, MUSK], '/locations': LOCATIONS }),
  )
})

function Harness({
  lines = [createEmptyProductLine()],
  stockDefault = null,
  seed,
  scanned,
}: {
  lines?: InvoiceProductDraft[]
  stockDefault?: Location | null
  seed?: Product
  scanned?: Product
}) {
  const form = useForm({
    defaultValues: {
      ...createEmptyInvoiceForm(),
      customers: [],
      products: lines,
    },
  })
  return (
    <>
      {lines.map((line, index) => (
        <ProductBlock
          key={line.key}
          form={form as never}
          lineIndex={index}
          onProductPicked={vi.fn()}
          initialProductForId={() => seed ?? null}
          catalogProductForId={() => scanned ?? null}
          productLabelForId={() => (scanned ?? seed)?.name ?? null}
          stockDefault={stockDefault}
          onLocationPicked={vi.fn()}
          locationLabelForId={(id) =>
            LOCATIONS.find((location) => location.id === id)?.name ?? null
          }
          onRemove={vi.fn()}
        />
      ))}
      <form.Subscribe selector={(state) => state.values.products}>
        {(value) => (
          <output data-testid="lines">{JSON.stringify(value)}</output>
        )}
      </form.Subscribe>
    </>
  )
}
function renderLines(props: Parameters<typeof Harness>[0] = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <Harness {...props} />
    </QueryClientProvider>,
  )
}
function drafts() {
  return JSON.parse(
    screen.getByTestId('lines').textContent,
  ) as InvoiceProductDraft[]
}
async function pick(label: string, line: number, name: RegExp) {
  const input = screen.getAllByLabelText(label, { selector: 'input' })[line]
  fireEvent.pointerDown(input)
  fireEvent.mouseDown(input)
  fireEvent.click(input)
  fireEvent.click(await screen.findByRole('option', { name }))
}

describe('product and location options', () => {
  it('disables a product only when no location has stock', () => {
    expect(productPickerOption(MUSK).disabled).toBeUndefined()
    expect(productPickerOption({ ...CAP, locations: [] })).toMatchObject({
      disabled: true,
      hint: 'Out of stock',
    })
  })

  it('shows the product’s stock at each location', () => {
    expect(soldFromOption(LOCATIONS[0], CAP).hint).toBe('3 available')
    expect(soldFromOption(LOCATIONS[1], CAP).disabled).toBe(true)
    expect(soldFromOption(LOCATIONS[1], CAP, true).disabled).toBeUndefined()
    expect(soldFromOption(LOCATIONS[1], null).disabled).toBeUndefined()
  })
})

describe('ProductBlock', () => {
  it('sells two products from different locations', async () => {
    renderLines({ lines: [createEmptyProductLine(), createEmptyProductLine()] })
    await pick('Product', 0, /Cap/)
    await pick('Sold From', 0, /Store 1/)
    await pick('Product', 1, /Musk/)
    await pick('Sold From', 1, /Store 2/)
    await waitFor(() =>
      expect(drafts()).toMatchObject([
        { productId: 'cap', branchId: 'store-1' },
        { productId: 'musk', branchId: 'store-2' },
      ]),
    )
    expect(screen.getByText('Available: 7')).toBeTruthy()
  })

  it('keeps the default location only for a product it stocks', async () => {
    renderLines({ stockDefault: LOCATIONS[0] })
    await waitFor(() => expect(drafts()[0].branchId).toBe('store-1'))
    await pick('Product', 0, /Musk/)
    await waitFor(() => expect(drafts()[0]).toMatchObject({ branchId: '' }))
    await pick('Product', 0, /Cap/)
    await waitFor(() => expect(drafts()[0].branchId).toBe('store-1'))
  })

  it('leaves a scanned line blank when the default does not stock it', async () => {
    const line = { ...createEmptyProductLine(), productId: 'musk' }
    renderLines({ lines: [line], scanned: MUSK, stockDefault: LOCATIONS[0] })
    expect(drafts()[0].branchId).toBe('')
    await pick('Sold From', 0, /Store 2/)
    await waitFor(() => expect(drafts()[0].branchId).toBe('store-2'))
    expect(screen.getByText('Available: 7')).toBeTruthy()
  })

  it('does not default to a location other lines have used up', async () => {
    const first = { ...createEmptyProductLine('store-1'), productId: 'cap' }
    renderLines({
      lines: [
        { ...first, quantity: 3 },
        { ...createEmptyProductLine(), productId: 'cap' },
      ],
      scanned: { ...CAP, locations: product('cap', 'Cap', [3, 1]).locations },
      stockDefault: LOCATIONS[0],
    })
    expect(drafts()[1].branchId).toBe('')
    await pick('Sold From', 1, /Store 2/)
    await waitFor(() =>
      expect(drafts().map((line) => line.branchId)).toEqual([
        'store-1',
        'store-2',
      ]),
    )
  })

  it('lets an edited line move to a location its saved row knows nothing of', async () => {
    renderLines({
      lines: [{ ...createEmptyProductLine('store-1'), productId: 'cap' }],
      seed: { ...CAP, locations: CAP.locations.slice(0, 1) },
      stockDefault: LOCATIONS[1],
    })
    expect(drafts()[0].branchId).toBe('store-1')
    expect(screen.getByText('Available: 3')).toBeTruthy()
    await pick('Sold From', 0, /Store 2/)
    await waitFor(() => expect(drafts()[0].branchId).toBe('store-2'))
    expect(screen.queryByText(/Available/)).toBeNull()
  })
})
