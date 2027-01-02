import * as React from 'react'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { parseAsInteger, useQueryState } from 'nuqs'
import {
  ArrowRightIcon,
  ClockAlertIcon,
  PrinterIcon,
  RefreshCwIcon,
  WrenchIcon,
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
import { PrintQueueButton } from '@/features/orders/components/sheet-status'
import { StageBadge } from '@/features/orders/components/stage-badge'
import { usePresetCounts } from '@/hooks/use-preset-counts'
import { useOrders } from '@/features/orders/hooks/use-orders'
import { useRepairs } from '@/features/orders/hooks/use-repairs'
import {
  currentStageLabel,
  repairStatusLabel,
} from '@/features/orders/lib/order-tracking'
import { TO_PRINT_PRESET } from '@/features/orders/lib/order-presets'
import { presetFilters, presetSort } from '@/lib/table-presets'
import type { OrderPreset } from '@/features/orders/lib/order-presets'
import { stageColor } from '@/features/orders/lib/stage-colors'
import type { Order, RepairListItem } from '@/features/orders/types/orders'
import { parseFilterDate } from '@/lib/filter-date'
import { toApiSearchParams } from '@/lib/list-params'
import { cn } from '@/lib/utils'
import {
  DEFAULT_LATE_DAYS,
  DEFAULT_REPAIR_DAYS,
  LATE_DAY_OPTIONS,
  REPAIR_DAY_OPTIONS,
  URGENT_PRESET,
  clampLateDays,
  daysSince,
  latePreset,
  lateRepairsRequest,
  ordersHref,
  repairsHref,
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
  const [rawRepairDays, setRepairDays] = useQueryState(
    'repairDays',
    parseAsInteger.withDefault(DEFAULT_REPAIR_DAYS),
  )
  const repairDays = clampLateDays(rawRepairDays, DEFAULT_REPAIR_DAYS)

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
    presets: [
      ...buckets.map((bucket) => bucket.preset),
      TO_PRINT_PRESET,
      URGENT_PRESET,
      late,
    ],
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
            been waiting too long. Garments back for a repair are counted
            separately, from the day the repair was booked in.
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
            void queryClient.invalidateQueries({ queryKey: ['repairs'] })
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
          headingId="to-print-heading"
          title="Sheets to print"
          icon={<PrinterIcon className="size-4 text-destructive" />}
          description="The workshop has no sheet for these, or an old one. Urgent first, then nearest promised date."
          preset={TO_PRINT_PRESET}
          total={counts[TO_PRINT_PRESET.id]}
          tone="danger"
          today={today}
          emptyMessage="Every order in production has its sheet."
          action={<PrintQueueButton today={today} />}
        />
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
          description={`Ordered more than ${plural(lateDays, 'day')} ago and still not ready, oldest first.`}
          preset={late}
          total={counts[late.id]}
          tone="danger"
          today={today}
          emptyMessage={`Nothing older than ${plural(lateDays, 'day')} is waiting.`}
          action={
            <DaysSelect
              label="Older than"
              options={LATE_DAY_OPTIONS}
              value={lateDays}
              onChange={(next) =>
                void setDays(next === DEFAULT_LATE_DAYS ? null : next)
              }
            />
          }
        />
        <RepairListPanel
          days={repairDays}
          today={today}
          action={
            <DaysSelect
              label="Repairs older than"
              options={REPAIR_DAY_OPTIONS}
              value={repairDays}
              onChange={(next) =>
                void setRepairDays(next === DEFAULT_REPAIR_DAYS ? null : next)
              }
            />
          }
        />
      </div>
    </div>
  )
}

function plural(count: number, unit: string) {
  return `${count} ${count === 1 ? unit : `${unit}s`}`
}

/** A cut-off in days, offering `options` plus whatever the URL already holds. */
function DaysSelect({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly number[]
  value: number
  onChange: (days: number) => void
}) {
  const choices = [...new Set<number>([...options, value])].sort(
    (a, b) => a - b,
  )
  return (
    <Select
      items={choices.map((option) => ({
        value: String(option),
        label: plural(option, 'day'),
      }))}
      value={String(value)}
      onValueChange={(next) => onChange(clampLateDays(Number(next), value))}
    >
      <SelectTrigger size="sm" aria-label={label} className="w-28">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {choices.map((option) => (
          <SelectItem key={option} value={String(option)}>
            {plural(option, 'day')}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * The frame every list on the page shares: a titled card with a count, a
 * short table, and a link to the full list. `pending` covers both the first
 * load and rows kept from a previous request (another cut-off), which aren't
 * this list's answer and so are shown as loading rather than as results.
 */
function ListPanel({
  headingId,
  title,
  icon,
  description,
  total,
  tone,
  action,
  columns,
  pending,
  isError,
  isEmpty,
  emptyMessage,
  errorMessage,
  footer,
  children,
}: {
  headingId: string
  title: string
  icon: React.ReactNode
  description: string
  total: number | undefined
  tone: 'warning' | 'danger'
  action?: React.ReactNode
  columns: string[]
  pending: boolean
  isError: boolean
  isEmpty: boolean
  emptyMessage: string
  errorMessage: string
  footer?: React.ReactNode
  children: React.ReactNode
}) {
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
              {columns.map((column) => (
                <TableHead key={column}>{column}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {pending ? (
              Array.from({ length: 3 }, (_, index) => (
                <TableRow key={index}>
                  <TableCell colSpan={columns.length}>
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : isError || isEmpty ? (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="h-20 text-center text-muted-foreground"
                >
                  {isError ? errorMessage : emptyMessage}
                </TableCell>
              </TableRow>
            ) : (
              children
            )}
          </TableBody>
        </Table>
      </div>

      {footer && (
        <footer className="mt-auto flex justify-end border-t px-4 py-2">
          {footer}
        </footer>
      )}
    </section>
  )
}

function OrderListPanel({
  preset,
  today,
  total,
  ...panel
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

  return (
    <ListPanel
      {...panel}
      total={total}
      columns={['Order', 'Customer', 'Stage', 'Ordered', 'Promised']}
      pending={isLoading || isPlaceholderData}
      isError={isError}
      isEmpty={orders.length === 0}
      errorMessage="Couldn't load these orders."
      footer={
        total !== undefined &&
        total > 0 && (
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
        )
      }
    >
      {orders.map((order) => (
        <OrderRow key={order.id} order={order} today={today} />
      ))}
    </ListPanel>
  )
}

/**
 * Repairs still in the workshop, booked in more than `days` days ago. Timed
 * from the repair's own `reportedOn`, not the original order's date, and with
 * its own cut-off: a repair is a shorter job than making a garment.
 */
function RepairListPanel({
  days,
  today,
  action,
}: {
  days: number
  today: Date
  action: React.ReactNode
}) {
  const request = lateRepairsRequest(days, today)
  const searchParams = toApiSearchParams({
    page: 1,
    perPage: LIST_SIZE,
    sorting: request.sort,
    filters: request.filters,
    joinOperator: 'and',
  })
  const {
    data: repairs,
    total,
    isLoading,
    isError,
    isPlaceholderData,
  } = useRepairs(searchParams)
  const pending = isLoading || isPlaceholderData

  return (
    <ListPanel
      headingId="late-repairs-heading"
      title="Repairs waiting too long"
      icon={<WrenchIcon className="size-4 text-destructive" />}
      description={`Booked in more than ${plural(days, 'day')} ago and not done yet, oldest first.`}
      total={pending || isError ? undefined : total}
      tone="danger"
      action={action}
      columns={['Order', 'Customer', 'Repair', 'Booked in', 'Status']}
      pending={pending}
      isError={isError}
      isEmpty={repairs.length === 0}
      emptyMessage={`No repair older than ${plural(days, 'day')} is waiting.`}
      errorMessage="Couldn't load these repairs."
      footer={
        !pending &&
        !isError &&
        total > 0 && (
          <Button
            variant="link"
            size="sm"
            className="px-0"
            nativeButton={false}
            render={<Link to={repairsHref()} />}
          >
            {total > LIST_SIZE ? `View all ${total}` : 'Open in Repairs'}
            <ArrowRightIcon className="rtl:rotate-180" />
          </Button>
        )
      }
    >
      {repairs.map((repair) => (
        <RepairRow key={repair.id} repair={repair} today={today} />
      ))}
    </ListPanel>
  )
}

function OrderCell({ id, number }: { id: string; number: number }) {
  return (
    <Link
      to="/orders/$orderId"
      params={{ orderId: id }}
      className="font-mono font-medium text-info hover:underline"
    >
      ORD-{number}
    </Link>
  )
}

function DateWithAge({ date, today }: { date: Date; today: Date }) {
  const age = daysSince(date, today)
  return (
    <>
      <div>{date.toLocaleDateString()}</div>
      <div className="text-xs text-muted-foreground tabular-nums">
        {age === 0 ? 'Today' : age === 1 ? '1 day ago' : `${age} days ago`}
      </div>
    </>
  )
}

function OrderRow({ order, today }: { order: Order; today: Date }) {
  const promised = parseFilterDate(order.targetDate ?? undefined)
  const overdue = promised !== undefined && promised < today
  return (
    <TableRow>
      <TableCell>
        <OrderCell id={order.id} number={order.orderNumber} />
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
        <DateWithAge date={order.invoiceDate} today={today} />
      </TableCell>
      <TableCell className={cn(overdue && 'font-medium text-destructive')}>
        {promised ? promised.toLocaleDateString() : '—'}
      </TableCell>
    </TableRow>
  )
}

function RepairRow({ repair, today }: { repair: RepairListItem; today: Date }) {
  // A bare calendar day reads as local midnight, not UTC.
  const bookedIn =
    parseFilterDate(repair.reportedOn) ?? new Date(repair.reportedOn)
  return (
    <TableRow>
      <TableCell>
        {repair.orderId !== null && repair.orderNumber !== null ? (
          <OrderCell id={repair.orderId} number={repair.orderNumber} />
        ) : (
          <span className="text-muted-foreground">Premade</span>
        )}
      </TableCell>
      <TableCell className="max-w-44">
        <CustomerLink
          customerId={repair.customerId}
          className="block truncate font-medium"
        >
          {repair.customerName}
        </CustomerLink>
        <span className="block truncate text-xs text-muted-foreground">
          {repair.garment}
        </span>
      </TableCell>
      <TableCell className="max-w-48">
        <span className="block truncate" title={repair.reason}>
          {repair.reason}
        </span>
      </TableCell>
      <TableCell className="leading-tight">
        {Number.isNaN(bookedIn.getTime()) ? (
          '—'
        ) : (
          <DateWithAge date={bookedIn} today={today} />
        )}
      </TableCell>
      <TableCell>
        <StatusBadge tone="warning">
          {repairStatusLabel(repair.status)}
        </StatusBadge>
      </TableCell>
    </TableRow>
  )
}
