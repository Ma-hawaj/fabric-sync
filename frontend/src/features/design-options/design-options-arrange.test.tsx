import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { allRowsKey, listResponse } from '@/lib/list-fixtures'
import { DesignOptionsArrangePage } from './design-options-arrange'
import type { DesignOption } from './types/design-option'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
}))
vi.mock('@/lib/api', () => ({
  apiBaseUrl: '/api',
  apiClient: { get: vi.fn(), put: vi.fn() },
  ApiError: class ApiError extends Error {},
}))

function option(
  id: string,
  category: string,
  sortOrder: number,
  overrides: Partial<DesignOption> = {},
): DesignOption {
  return {
    id,
    category,
    slug: id,
    label: id.toUpperCase(),
    cost: 0,
    sortOrder,
    isActive: true,
    isDefault: false,
    hasImage: false,
    imageUrl: `/design-options/${id}/image?v=1`,
    ...overrides,
  }
}

function renderPage(options: DesignOption[]) {
  const client = new QueryClient()
  client.setQueryData(allRowsKey('design-options'), listResponse(options))
  render(
    <QueryClientProvider client={client}>
      <DesignOptionsArrangePage />
    </QueryClientProvider>,
  )
}

describe('DesignOptionsArrangePage', () => {
  it('shows one category in picker order with retired options apart', () => {
    renderPage([
      option('kandora', 'thob_type', 2),
      option('saudi', 'thob_type', 1),
      option('old', 'thob_type', 3, { isActive: false }),
      option('china', 'neck', 1),
    ])

    const handles = screen.getAllByRole('button', { name: /^Move / })
    expect(handles.map((handle) => handle.getAttribute('aria-label'))).toEqual([
      'Move SAUDI, position 1',
      'Move KANDORA, position 2',
    ])
    // Retired options are listed, but not draggable.
    expect(screen.getByRole('heading', { name: 'Retired' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Move OLD/ })).toBeNull()
    // Nothing to save until something moves.
    expect(
      screen
        .getByRole('button', { name: 'Save order' })
        .hasAttribute('disabled'),
    ).toBe(true)
  })

  it('switches category from the tabs', () => {
    renderPage([option('saudi', 'thob_type', 1), option('china', 'neck', 1)])

    const tabs = screen.getByRole('tablist', { name: 'Design category' })
    fireEvent.click(within(tabs).getByRole('tab', { name: /Collar/ }))

    expect(screen.getByRole('button', { name: /Move CHINA/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Move SAUDI/ })).toBeNull()
  })
})
