import { Fragment } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { MoreHorizontalIcon } from 'lucide-react'
import type { Menu } from '@base-ui/react/menu'
import { useAuth } from '@/lib/auth'
import { canAccess, hasRole } from '@/lib/permissions'
import type { Role } from '@/lib/permissions'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

export interface RowActionItem {
  permission?: { method: string; path: string }
  /** Further limits the item to these roles (managers and admins override). */
  role?: Role | readonly Role[]
  label: string
  icon?: ComponentType<{ className?: string }>
  onClick?: () => void
  disabled?: boolean
  destructive?: boolean
  render?: Menu.Item.Props['render']
  /** Menu items shown in a submenu; mounted only once it is opened. */
  submenu?: ReactNode
}

/** `false`/`null` entries are skipped, so an item can be written inline. */
export interface RowActionGroup {
  label: string
  items: (RowActionItem | false | null | undefined)[]
}

/**
 * A table row's actions menu, in named sections. Every page keeps the same
 * order: Open (pages and related records), then the work done on the row
 * (Edit, Production, Stock, Payment...), then Print & Send, and last whatever
 * retires, cancels or voids it. Items the user may not use are left out, and
 * a section left with nothing disappears; a lone section needs no heading.
 */
export function RowActions({
  groups,
  className,
}: {
  groups: RowActionGroup[]
  className?: string
}) {
  const { user } = useAuth()
  const isAllowed = ({ permission, role }: RowActionItem) =>
    (!permission || canAccess(user, permission.method, permission.path)) &&
    (!role || hasRole(user, role))
  const visibleGroups = groups
    .map(({ label, items }) => ({
      label,
      items: items.flatMap((item) => (item && isAllowed(item) ? [item] : [])),
    }))
    .filter((group) => group.items.length > 0)
  if (!visibleGroups.length) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          'inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30',
          className,
        )}
        aria-label="Actions"
      >
        <MoreHorizontalIcon className="h-4 w-4" />
      </DropdownMenuTrigger>
      {/* Beside the button, sliding up or down to fit: below it, a long menu
          would only get the space under its row and have to scroll. */}
      <DropdownMenuContent
        side="inline-start"
        align="start"
        collisionAvoidance={{ side: 'flip', align: 'shift' }}
        className="w-56"
      >
        {visibleGroups.map((group, index) => (
          <Fragment key={group.label}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              {visibleGroups.length > 1 && (
                <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
              )}
              {group.items.map((item) => (
                <ActionItem key={item.label} item={item} />
              ))}
            </DropdownMenuGroup>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ActionItem({ item }: { item: RowActionItem }) {
  const Icon = item.icon
  if (item.submenu)
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={item.disabled}>
          {Icon && <Icon className="h-4 w-4" />}
          {item.label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>{item.submenu}</DropdownMenuSubContent>
      </DropdownMenuSub>
    )
  return (
    <DropdownMenuItem
      onClick={item.onClick}
      disabled={item.disabled}
      variant={item.destructive ? 'destructive' : 'default'}
      render={item.render}
    >
      {Icon && <Icon className="h-4 w-4" />}
      {item.label}
    </DropdownMenuItem>
  )
}
