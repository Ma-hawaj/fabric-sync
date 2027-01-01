import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAuth } from '@/lib/auth'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import type { Role } from '@/lib/permissions'
import { RowActions } from './row-actions'
import type { RowActionGroup } from './row-actions'

const session = vi.mocked(useAuth).getMockImplementation()!
afterEach(() => vi.mocked(useAuth).mockImplementation(session))

function signInAs(role: Role) {
  const auth = session()
  vi.mocked(useAuth).mockReturnValue({
    ...auth,
    user: { ...auth.user!, roles: [role] },
  })
}

const groups: RowActionGroup[] = [
  { label: 'View & Edit', items: [{ label: 'View Details' }, null, false] },
  {
    label: 'Status',
    items: [
      {
        label: 'Cancel Order',
        permission: { method: 'POST', path: '/orders/:id/cancel' },
        destructive: true,
      },
    ],
  },
  { label: 'Empty', items: [] },
]

async function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
  return within(await screen.findByRole('menu'))
}

describe('RowActions', () => {
  it('puts the items under named sections and leaves empty ones out', async () => {
    render(<RowActions groups={groups} />)
    const menu = await openMenu()
    const status = menu.getByRole('group', { name: 'Status' })
    expect(
      within(status).getByRole('menuitem', { name: 'Cancel Order' }),
    ).toBeTruthy()
    expect(menu.getAllByRole('group')).toHaveLength(2)
    expect(menu.queryByText('Empty')).toBeNull()
  })

  it('drops a section the user may not use, and a lone section’s heading', async () => {
    signInAs('sales')
    render(<RowActions groups={groups} />)
    const menu = await openMenu()
    expect(menu.getByRole('menuitem', { name: 'View Details' })).toBeTruthy()
    expect(menu.queryByRole('menuitem', { name: 'Cancel Order' })).toBeNull()
    expect(menu.queryByText('Status')).toBeNull()
    expect(menu.queryByText('View & Edit')).toBeNull()
  })

  it('renders no button when nothing is allowed', () => {
    signInAs('sales')
    render(<RowActions groups={[groups[1]]} />)
    expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull()
  })

  it('opens a submenu', async () => {
    render(
      <RowActions
        groups={[
          {
            label: 'View',
            items: [
              {
                label: 'View Customer',
                submenu: <DropdownMenuItem>Omar</DropdownMenuItem>,
              },
            ],
          },
        ]}
      />,
    )
    const menu = await openMenu()
    expect(screen.queryByRole('menuitem', { name: 'Omar' })).toBeNull()
    fireEvent.click(menu.getByRole('menuitem', { name: 'View Customer' }))
    expect(await screen.findByRole('menuitem', { name: 'Omar' })).toBeTruthy()
  })
})
