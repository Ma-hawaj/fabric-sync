import * as React from 'react'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { parseAsInteger, useQueryState } from 'nuqs'
import {
  ArrowRightIcon,
  ClockAlertIcon,
  RefreshCwIcon,
  ZapIcon,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from '@/components/status-badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CustomerLink } from '@/features/customers/components/customer-link'
import { useOrderStages } from '@/features/order-stages/hooks/use-order-stages'
import { StageBadge } from '@/features/orders/components/stage-badge'
import { usePresetCounts } from '@/hooks/use-preset-counts'
import { useOrders } from '@/features/orders/hooks/use-orders'
import { currentStageLabel } from '@/features/orders/lib/order-tracking'
import { presetFilters, presetSort } from '@/lib/table-presets'
import type { OrderPreset } from '@/features/orders/lib/order-presets'
import { stageColor } from '@/features/orders/lib/stage-colors'
import type { Order } from '@/features/orders/types/orders'
import { parseFilterDate } from '@/lib/filter-date'
import { toApiSearchParams } from '@/lib/list-params'
import { cn } from '@/lib/utils'
import {
  DEFAULT_LATE_DAYS,
  LATE_DAY_OPTIONS,
  URGENT_PRESET,
  clampLateDays,
  daysSince,
  latePreset,
  ordersHref,
  stageBuckets,
} from './lib/production-dashboard'

/** Rows shown per list before "View all" takes over. */
const LIST_SIZE = 10

function startOfToday() {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

/**
 * Today's local date, as state: it rolls over at the next local midnight, so a
 * page left open overnight moves its date-based cut-offs on by itself rather
 * than waiting for something else to re-render it. `refresh` re-reads it.
 */
function useToday() {
  const [today, setToday] = useState(startOfToday)
  const refresh = React.useCallback(() => {
    const next = startOfToday()
    setToday((current) =>
      current.getTime() === next.getTime() ? current : next,
    )
  }, [])
  React.useEffect(() => {
    const midnight = new Date(today)
    midnight.setDate(midnight.getDate() + 1)
    const timer = window.setTimeout(
      refresh,
      Math.max(0, midnight.getTime() - Date.now()) + 1000,
    )
    return () => window.clearTimeout(timer)
  }, [today, refresh])
  return [today, refresh] as const
}

/**
 * A link to the Orders page with a preset's rules in its URL. The href carries
 * its own query string, the way nuqs itself navigates, rather than a `search`
 * object: the router's default search serializer would quote the JSON values.
 */
function OrdersLink({
  preset,
  today,
  ...props
}: Omit<React.ComponentProps<typeof Link>, 'to' | 'search'> & {
  preset: OrderPreset
  today: Date
}) {
  return <Link {...props} to={ordersHref(preset, today)} />
}

export function ProductionDashboardPage() {
  const queryClient = useQueryClient()
  const {
    data: stages = [],
    isLoading: stagesLoading,
    isError: stagesFailed,
  } = useOrderStages()
  const [days, setDays] = useQueryState(
    'lateDays',
    parseAsInteger.withDefault(DEFAULT_LATE_DAYS),
  )
  const lateDays = clampLateDays(days)

  const [today, refreshToday] = useToday()
  // Without the catalog the buckets would miss every real stage, so a failed
  // load shows no stage counts (and no total) rather than misleading ones.
  const buckets = React.useMemo(
    () => (stagesFailed ? [] : stageBuckets(stages)),
    [stages, stagesFailed],
  )
  const late = React.useMemo(() => latePreset(lateDays), [lateDays])

  const counts = usePresetCounts({
    queryName: 'orders',
    endpoint: '/orders',
    presets: [...buckets.map((bucket) => bucket.preset), URGENT_PRESET, late],
    today,
  })
  const inProduction =
    !stagesFailed &&
    !stagesLoading &&
    buckets.every((bucket) => counts[bucket.preset.id] !== undefined)
      ? buckets.reduce(
          (sum, bucket) => sum + (counts[bucket.preset.id] ?? 0),
          0,
        )
      : undefined
  const busiest = Math.max(
    1,
    ...buckets.map((bucket) => counts[bucket.preset.id] ?? 0),
  )

  return (
    <div className="flex min-w-0 flex-col gap-6 pb-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Production{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {inProduction === undefined
                ? '…'
                : `${inProduction.toLocaleString()} in production`}
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Where every open order is in the workshop, what's urgent, and what's
            been waiting too long.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            refreshToday()
            // The catalog too: counts against a stale stage list would miss
            // orders already in a stage added elsewhere.
            void queryClient.invalidateQueries({ queryKey: ['order-stages'] })
            void queryClient.invalidateQueries({ queryKey: ['orders'] })
          }}
        >
          <RefreshCwIcon />
          Refresh
        </Button>
      </div>

      <section aria-labelledby="stage-counts-heading" className="space-y-3">
        <h2
          id="stage-counts-heading"
          className="text-sm font-medium text-muted-foreground"
        >
          Orders by stage
        </h2>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-8">
          {stagesFailed ? (
            <li
              role="alert"
              className="col-span-full rounded-xl border border-dashed p-4 text-sm text-destructive"
            >
              Couldn't load the production stages, so stage counts aren't shown.
              Try Refresh.
            </li>
          ) : stagesLoading ? (
            Array.from({ length: 8 }, (_, index) => (
              <li key={index}>
                <Skeleton className="h-24 rounded-xl" />
              </li>
            ))
          ) : (
            buckets.map((bucket) => {
              const count = counts[bucket.preset.id]
              const color = stageColor(bucket.stageName, stages)
              return (
                <li key={bucket.preset.id}>
                  <OrdersLink
                    preset={bucket.preset}
                    today={today}
                    aria-label={
                      count === undefined
                        ? bucket.label
                        : `${bucket.label}: ${count} ${count === 1 ? 'order' : 'orders'}`
                    }
                    title={bucket.description}
                    className={cn(
                      'flex h-full flex-col gap-2 rounded-xl border bg-card p-3 transition-colors hover:bg-muted/50',
                      count === 0 && 'border-dashed',
                    )}
                  >
                    <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          color.dot,
                        )}
                      />
                      <span className="truncate">{bucket.label}</span>
                    </span>
                    {count === undefined ? (
                      <Skeleton className="h-8 w-10" />
                    ) : (
                      <span
                        className={cn(
                          'text-3xl font-semibold tabular-nums',
                          count === 0 && 'text-muted-foreground',
                        )}
                      >
                        {count}
                      </span>
                    )}
                    <span
                      aria-hidden="true"
                      className="mt-auto h-1 overflow-hidden rounded-full bg-muted"
                    >
                      <span
                        className={cn('block h-full rounded-full', color.dot)}
                        style={{
                          width: `${((count ?? 0) / busiest) * 100}%`,
                        }}
                      />
                    </span>
                  </OrdersLink>
                </li>
              )
            })
          )}
        </ul>
      </section>

      <div className="grid gap-6 xl:grid-cols-2">
        <OrderListPanel
          headingId="urgent-heading"
          title="Urgent orders"
          icon={<ZapIcon className="size-4 fill-current text-warning" />}
          description="Marked urgent and not ready yet, nearest promised date first."
          preset={URGENT_PRESET}
          total={counts[URGENT_PRESET.id]}
          tone="warning"
          today={today}
          emptyMessage="No urgent orders in production."
        />
        <OrderListPanel
          headingId="late-heading"
          title="Waiting too long"
          icon={<ClockAlertIcon className="size-4 text-destructive" />}
          description={`Ordered more than ${lateDays} ${lateDays === 1 ? 'day' : 'days'} ago and still not ready, oldest first.`}
          preset={late}
          total={counts[late.id]}
          tone="danger"
          today={today}
          emptyMessage={`Nothing older than ${lateDays} days is waiting.`}
          action={
            <Select
              items={LATE_DAY_OPTIONS.map((option) => ({
                value: String(option),
                label: `${option} days`,
              }))}
              value={String(lateDays)}
              onValueChange={(value) => {
                const next = clampLateDays(Number(value))
                void setDays(next === DEFAULT_LATE_DAYS ? null : next)
              }}
            >
              <SelectTrigger size="sm" aria-label="Older than" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* Keep a value typed into the URL selectable. */}
                {[...new Set<number>([...LATE_DAY_OPTIONS, lateDays])]
                  .sort((a, b) => a - b)
                  .map((option) => (
                    <SelectItem key={option} value={String(option)}>
                      {option} {option === 1 ? 'day' : 'days'}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          }
        />
      </div>
    </div>
  )
}

function OrderListPanel({
  headingId,
  title,
  icon,
  description,
  preset,
  total,
  tone,
  today,
  emptyMessage,
  action,
}: {
  headingId: string
  title: string
  icon: React.ReactNode
  description: string
  preset: OrderPreset
  total: number | undefined
  tone: 'warning' | 'danger'
  today: Date
  emptyMessage: string
  action?: React.ReactNode
}) {
  // Rebuilt each render; the serialized request is the cache key.
  const searchParams = toApiSearchParams({
    page: 1,
    perPage: LIST_SIZE,
    sorting: presetSort(preset),
    filters: presetFilters(preset, today),
    joinOperator: 'and',
  })
  const {
    data: orders,
    isLoading,
    isError,
    isPlaceholderData,
  } = useOrders(searchParams)
  // Rows kept from the previous request (another cut-off) aren't this list's
  // answer, so they're shown as loading rather than as results.
  const pending = isLoading || isPlaceholderData

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col rounded-xl border bg-card"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b p-4">
        <div className="min-w-0">
          <h2
            id={headingId}
            className="flex items-center gap-2 font-medium leading-tight"
          >
            {icon}
            {title}
            {total !== undefined && (
              <StatusBadge
                tone={total > 0 ? tone : 'neutral'}
                className="tabular-nums"
              >
                {total}
              </StatusBadge>
            )}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">{description}</p>
        </div>
        {action}
      </header>

      <div className="min-w-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead>Ordered</TableHead>
              <TableHead>Promised</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pending ? (
              Array.from({ length: 3 }, (_, index) => (
                <TableRow key={index}>
                  <TableCell colSpan={5}>
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : isError || orders.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={5}
                  className="h-20 text-center text-muted-foreground"
                >
                  {isError ? "Couldn't load these orders." : emptyMessage}
                </TableCell>
              </TableRow>
            ) : (
              orders.map((order) => (
                <OrderRow key={order.id} order={order} today={today} />
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {total !== undefined && total > 0 && (
        <footer className="mt-auto flex justify-end border-t px-4 py-2">
          <Button
            variant="link"
            size="sm"
            className="px-0"
            nativeButton={false}
            render={<OrdersLink preset={preset} today={today} />}
          >
            {total > LIST_SIZE ? `View all ${total}` : 'Open in Orders'}
            <ArrowRightIcon className="rtl:rotate-180" />
          </Button>
        </footer>
      )}
    </section>
  )
}

function OrderRow({ order, today }: { order: Order; today: Date }) {
  const age = daysSince(order.invoiceDate, today)
  const promised = parseFilterDate(order.targetDate ?? undefined)
  const overdue = promised !== undefined && promised < today
  return (
    <TableRow>
      <TableCell>
        <Link
          to="/orders/$orderId"
          params={{ orderId: order.id }}
          className="font-mono font-medium text-info hover:underline"
        >
          ORD-{order.orderNumber}
        </Link>
      </TableCell>
      <TableCell className="max-w-44">
        <CustomerLink
          customerId={order.customerId}
          className="block truncate font-medium"
        >
          {order.customerName}
        </CustomerLink>
        <span className="block truncate text-xs text-muted-foreground">
          {order.material}
        </span>
      </TableCell>
      <TableCell>
        <StageBadge label={currentStageLabel(order)} />
      </TableCell>
      <TableCell className="leading-tight">
        <div>{order.invoiceDate.toLocaleDateString()}</div>
        <div className="text-xs text-muted-foreground tabular-nums">
          {age === 0 ? 'Today' : age === 1 ? '1 day ago' : `${age} days ago`}
        </div>
      </TableCell>
      <TableCell className={cn(overdue && 'font-medium text-destructive')}>
        {promised ? promised.toLocaleDateString() : '—'}
      </TableCell>
    </TableRow>
  )
}
