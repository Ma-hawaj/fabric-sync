import { useAuth } from '@/lib/auth'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { OrderDetailPage } from './order-detail'
import { apiClient } from '@/lib/api'
import type { OrderDetail } from './types/orders'
import { STAFF_USER } from '@/features/users/test-fixtures'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children: React.ReactNode
    to: string
    className?: string
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}))

// The tracking panel queries locations and staff on its own; without a live
// backend they come back empty so the pickers render with nothing selected.
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  apiClient: {
    get: vi.fn().mockImplementation((url: string) =>
      Promise.resolve({
        data: url.startsWith('/locations')
          ? { data: [], total: 0, page: 1, perPage: 20 }
          : [],
      }),
    ),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const ORDER: OrderDetail = {
  id: 'order-1',
  orderNumber: 7,
  invoiceId: 'inv-1',
  invoiceDate: new Date('2026-07-28'),
  measurementId: 'm-1',
  customerId: 'cust-1',
  customerNumber: 23,
  customerName: 'Ahmed Al-Mansoori',
  customerMobile: '+973-3311-2233',
  material: 'Japanese Toray Cotton',
  materialSource: 'shop',
  materialSku: 'JTC-001',
  materialAmount: 3.5,
  price: 100,
  isUrgent: false,
  urgentCharge: 0,
  status: 'pending',
  outcome: 'active',
  closureReason: null,
  closedAt: null,
  closedBy: null,
  creditAmount: null,
  retainedCharge: 0,
  restoredMaterialQuantity: 0,
  collectedAt: null,
  thobeType: 'thobx',
  fPocket: 'round',
  sPocket: 'type-2',
  collar: '3',
  sleeve: 'open',
  patti: 'normal',
  emd: '6',
  moreDetails: 'Double stitching on hem.',
  productionLocationId: null,
  productionLocation: null,
  productionLocationInferred: false,
  receivingLocationId: 'branch-1',
  receivingLocation: 'Manama Main Branch',
  invoiceNumber: 42,
  stages: [
    {
      stageId: 'stage-1',
      name: 'Cutting',
      sortOrder: 1,
      requiresDelivery: false,
      applicable: true,
      status: 'done',
      startedAt: '2026-07-28T00:00:00Z',
      completedAt: '2026-07-28T10:00:00Z',
      locationId: null,
      location: null,
      notes: null,
      assigneeId: null,
      assigneeName: null,
    },
  ],
  currentStage: 'Sewing',
  repairs: [],
  invoiceTotalPrice: 300,
  invoiceAmountPaid: 120,
  invoicePaymentStatus: 'partial',
  invoiceBalanceDue: 180,
  invoiceGiftCardRedeemed: 0,
  invoicePaymentMethod: 'benefit',
  measurement: {
    id: 'm-1',
    customerId: 'c-1',
    readableId: 'C-23-001',
    date: new Date('2026-07-28'),
    frontHeight: 120,
    chest: 50,
  },
}

function designCatalogFixture() {
  const option = (
    id: string,
    category: string,
    slug: string,
    label: string,
    sortOrder: number,
    isActive = true,
  ) => ({
    id,
    category,
    slug,
    label,
    sortOrder,
    isActive,
    hasImage: false,
    imageUrl: `/design-options/${id}/image`,
  })
  return {
    data: [
      option('o1', 'thob_type', 'thobx', 'Thobx', 1),
      option('o2', 'front_pocket', 'round', 'Round', 1),
      option('o2b', 'side_pocket', 'type-2', '2', 2),
      option('o3', 'neck', '3', '3', 1),
      option('o4', 'sleeve', 'open', 'Open', 1),
      option('o5', 'patti', 'normal', 'Normal', 1),
      option('o6', 'emd', '6', '6', 6),
      option('o7', 'emd', 'retired-emd', 'Retired EMD', 7, false),
    ],
    page: 1,
    perPage: 6,
    total: 6,
    pageCount: 1,
  }
}

function renderPage(order = ORDER) {
  const client = new QueryClient()
  client.setQueryData(['users'], [STAFF_USER])
  client.setQueryData(['orders', order.id], order)
  client.setQueryData(['design-options', ''], designCatalogFixture())
  return render(
    <QueryClientProvider client={client}>
      <OrderDetailPage orderId="order-1" />
    </QueryClientProvider>,
  )
}

const DELIVERY_STAGE = {
  stageId: 'stage-2',
  name: 'Location delivery',
  sortOrder: 2,
  requiresDelivery: true,
  applicable: true,
  status: 'pending',
  startedAt: '2026-07-28T10:00:00Z',
  completedAt: null,
  locationId: null,
  location: null,
  notes: null,
  assigneeId: null,
  assigneeName: null,
} as const

function renderDeliveryOrder(overrides: Partial<OrderDetail> = {}) {
  const order: OrderDetail = {
    ...ORDER,
    id: 'order-2',
    productionLocationId: 'branch-2',
    productionLocation: 'Muharraq Store',
    stages: [...ORDER.stages, { ...DELIVERY_STAGE }],
    currentStage: 'Location delivery',
    ...overrides,
  }
  const client = new QueryClient()
  client.setQueryData(['users'], [STAFF_USER])
  client.setQueryData(['orders', order.id], order)
  client.setQueryData(['design-options', ''], designCatalogFixture())
  return render(
    <QueryClientProvider client={client}>
      <OrderDetailPage orderId={order.id} />
    </QueryClientProvider>,
  )
}

describe('OrderDetailPage', () => {
  it('shows the saved customer address for a delivery order', () => {
    renderPage({
      ...ORDER,
      collectionMethod: 'delivery',
      customerAddress: 'Building 2, Road 3',
      receivingLocationId: null,
      receivingLocation: null,
    })
    expect(screen.getByText('Customer address')).toBeTruthy()
    expect(screen.getByText('Building 2, Road 3')).toBeTruthy()
    expect(screen.queryByText('Collection location')).toBeNull()
  })
  it.each(['cancelled', 'returned'] as const)(
    'keeps a %s order and its production history read-only',
    (outcome) => {
      renderDeliveryOrder({
        outcome,
        closureReason: 'Customer changed plans',
        creditAmount: 90,
        retainedCharge: 10,
        restoredMaterialQuantity: 2,
        closedBy: STAFF_USER.id,
        closedAt: '2026-10-24T09:00:00Z',
      })
      expect(screen.getByText('Customer changed plans')).toBeTruthy()
      expect(screen.getByText('Production history')).toBeTruthy()
      expect(screen.getByText(STAFF_USER.name)).toBeTruthy()
      expect(screen.queryByText(STAFF_USER.id)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Cancel Order' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Return Order' })).toBeNull()
      expect(
        screen
          .getByRole('button', { name: /Mark Collected/ })
          .hasAttribute('disabled'),
      ).toBe(true)
    },
  )

  it('titles the page with the human-readable order number', () => {
    renderPage()

    expect(screen.queryByText('Order ORD-7')).toBeTruthy()
    // The parent invoice's number stays alongside as context.
    expect(screen.queryByText('INV-42')).toBeTruthy()
    expect(screen.queryByText('Manama Main Branch')).toBeTruthy()
  })

  it('shows the customer and the material the order was cut from', () => {
    renderPage()

    // The customer's number and name (header and card) open their page.
    expect(
      screen.getByRole('link', { name: 'C-23' }).getAttribute('href'),
    ).toBe('/customers/$customerId')
    expect(screen.getByText('C-23-001')).toBeTruthy()
    expect(
      screen.getAllByRole('link', { name: 'Ahmed Al-Mansoori' }),
    ).toHaveLength(2)
    expect(screen.queryByText('Japanese Toray Cotton')).toBeTruthy()
    expect(screen.queryByText('3.5 m')).toBeTruthy()
  })

  it('lists the measurement the garment was cut to', () => {
    renderPage()

    // Group title and the two recorded values.
    expect(screen.queryByText('Body Dimensions')).toBeTruthy()
    expect(screen.queryAllByText('Front Height').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('120').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('Chest').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('50').length).toBeGreaterThan(0)

    // The measurement template draws the thobe sheet with its values.
    expect(screen.queryByText('Thobe Sheet')).toBeTruthy()
  })

  it('renders the production checklist with its stages', () => {
    renderPage()

    expect(screen.queryByText('Production')).toBeTruthy()
    expect(screen.queryByText('Cutting')).toBeTruthy()
    expect(screen.queryByText('Sewing')).toBeTruthy()
  })

  it('offers to print the order sheet', () => {
    renderPage()

    expect(screen.queryByText('Print Sheet')).toBeTruthy()
  })

  it('waits for the detail rather than rendering an empty page', () => {
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <OrderDetailPage orderId="order-1" />
      </QueryClientProvider>,
    )

    expect(screen.queryByText('Loading order...')).toBeTruthy()
    expect(screen.queryByText('Order ORD-7')).toBeNull()
  })

  it('sends a delivery to the receiving branch with no destination picker', () => {
    renderDeliveryOrder()

    expect(screen.queryByText('Delivers to Manama Main Branch.')).toBeTruthy()
    expect(screen.queryByText('Deliver To')).toBeNull()

    const done = screen.getByRole('button', { name: 'Done' })
    expect((done as HTMLButtonElement).disabled).toBe(false)
  })

  it.each([true, false])(
    'records the correct location when requiresDelivery is %s',
    async (requiresDelivery) => {
      vi.mocked(apiClient.post).mockClear()
      renderDeliveryOrder({
        stages: [{ ...DELIVERY_STAGE, requiresDelivery }],
      })
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      await waitFor(() =>
        expect(apiClient.post).toHaveBeenCalledWith(
          '/orders/order-2/stages/stage-2',
          {
            status: 'done',
            locationId: requiresDelivery ? 'branch-1' : undefined,
          },
        ),
      )
    },
  )

  it('shows every design choice with its catalog label and note', () => {
    renderPage()

    expect(screen.queryByText('Design')).toBeTruthy()
    // Catalog ids resolve to their display labels.
    expect(screen.queryByText('Thobx')).toBeTruthy()
    expect(screen.queryByText('Round')).toBeTruthy()
    // EMD resolves like every other slot.
    expect(screen.queryByText('EMD')).toBeTruthy()
    expect(screen.queryByText('6')).toBeTruthy()
    // Slot titles stay visible so staff can quote each choice back.
    expect(screen.queryByText('Thobe Type')).toBeTruthy()
    expect(screen.queryByText('Front Pocket')).toBeTruthy()
    expect(screen.queryByText('Side Pocket')).toBeTruthy()
    expect(screen.queryByText('Double stitching on hem.')).toBeTruthy()
  })

  it('falls back to raw text for design values that predate the catalog', () => {
    renderDeliveryOrder({
      thobeType: 'Saudi',
      fPocket: null,
      sPocket: null,
      collar: null,
      sleeve: null,
      patti: null,
      emd: null,
      moreDetails: null,
    })

    expect(screen.queryByText('Saudi')).toBeTruthy()
  })

  it('keeps retired catalog labels on historical orders', () => {
    renderPage({ ...ORDER, emd: 'retired-emd' })

    expect(screen.queryByText('Retired EMD')).toBeTruthy()
  })

  it('notes when an order carries no design choices at all', () => {
    renderDeliveryOrder({
      thobeType: null,
      fPocket: null,
      sPocket: null,
      collar: null,
      sleeve: null,
      patti: null,
      emd: null,
      moreDetails: null,
    })

    expect(screen.queryByText('No design choices recorded.')).toBeTruthy()
  })

  it('blocks a delivery while the receiving branch is unknown', () => {
    renderDeliveryOrder({
      receivingLocationId: null,
      receivingLocation: null,
    })

    expect(
      screen.queryByText(
        'Set a receiving branch on the invoice before completing this delivery.',
      ),
    ).toBeTruthy()

    const done = screen.getByRole('button', { name: 'Done' })
    expect((done as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('order workflow role boundaries', () => {
  const defaultSession = vi.mocked(useAuth).getMockImplementation()!
  afterEach(() => vi.mocked(useAuth).mockImplementation(defaultSession))

  it('lets production record stages while hiding financial and assignment actions', () => {
    const session = defaultSession()
    vi.mocked(useAuth).mockReturnValue({
      ...session,
      user: { ...session.user!, roles: ['production'] },
    })
    renderDeliveryOrder({
      stages: [{ ...DELIVERY_STAGE, assigneeName: 'Assigned Tailor' }],
    })
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
    expect(screen.getByText('Assigned Tailor')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Mark Collected' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Cancel Order' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Log Repair' })).toBeNull()
    expect(screen.queryByRole('link', { name: /View invoice/ })).toBeNull()
  })

  it('lets sales collect orders and log repairs while keeping production stages read-only', () => {
    const session = defaultSession()
    vi.mocked(useAuth).mockReturnValue({
      ...session,
      user: { ...session.user!, roles: ['sales'] },
    })
    renderDeliveryOrder()
    expect(screen.getByRole('button', { name: 'Mark Collected' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Log Repair' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Cancel Order' })).toBeNull()
  })
})
