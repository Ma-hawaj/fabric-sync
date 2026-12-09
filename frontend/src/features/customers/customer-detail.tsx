import { invoiceReference } from '@/features/invoices/lib/invoice-reference'
import * as React from 'react'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { CURRENCY } from '@/lib/currency'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import { printMeasurements } from './lib/print-measurements'
import { formatMeasurement } from './lib/format-measurement'
import {
  ArrowLeftIcon,
  Ruler,
  ShieldAlert,
  Sparkles,
  User,
  Calendar,
  PencilIcon,
  Receipt,
  PrinterIcon,
} from 'lucide-react'
import { ThobDiagram } from './components/thob-diagram'
import {
  MEASUREMENT_GROUPS,
  fieldsInGroup,
  measurementValue,
} from './data/measurement-fields'
import { useCustomer } from './hooks/use-customer'
import type { Customer, Measurement } from './types/customers'

/**
 * A customer's own page: contact details, invoice history, and every
 * measurement visit drawn on the thobe sheet. Loaded by id, so any customer
 * reference elsewhere in the app can link straight here.
 */
export function CustomerDetailPage({ customerId }: { customerId: string }) {
  const { data: customer, isLoading, isError } = useCustomer(customerId)

  if (isLoading) {
    return (
      <div className="text-center text-sm text-muted-foreground">
        Loading customer details...
      </div>
    )
  }

  if (isError || !customer) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center text-sm text-destructive">
        Could not load this customer.
      </div>
    )
  }

  return <CustomerDetail customer={customer} />
}

export function CustomerDetail({ customer }: { customer: Customer }) {
  // Only the visit staff picked is held; with none picked (or the picked one
  // gone after a refetch) the newest visit shows. A refetch therefore keeps
  // the selection instead of snapping back to the latest record.
  const [selectedMeasurementId, setSelectedMeasurementId] = useState<
    string | null
  >(null)
  const [hoveredField, setHoveredField] = useState<string | null>(null)
  const [isPrinting, setIsPrinting] = useState(false)

  const customerInvoices = customer.invoices
  // `measurements[0]` is typed as always present; a customer with no visits
  // yet has none, so that case is spelled out.
  const activeMeasurement: Measurement | null =
    customer.measurements.find((m) => m.id === selectedMeasurementId) ??
    (customer.measurements.length > 0 ? customer.measurements[0] : null)

  const handlePrint = React.useCallback(() => {
    if (!activeMeasurement) return
    setIsPrinting(true)
    const pending = printMeasurements(customer, activeMeasurement)
    toast.promise(pending, {
      loading: 'Preparing measurements...',
      success: 'Print dialog opened.',
      error: 'Failed to generate measurement document.',
    })
    void pending.finally(() => setIsPrinting(false))
  }, [customer, activeMeasurement])

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/customers"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="h-4 w-4" />
          Customers
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-info/10 text-info">
            <User className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold leading-tight tracking-tight">
              {customer.name}
            </h1>
            {customer.nameArabic && (
              <p dir="rtl" className="text-muted-foreground">
                {customer.nameArabic}
              </p>
            )}
            <p className="text-muted-foreground">
              <span className="font-mono">C-{customer.customerNumber}</span>
              {' · '}
              <span dir="ltr">{customer.mobileNo}</span>
            </p>
            {customer.address && (
              <p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">
                {customer.address}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            nativeButton={false}
            render={
              <Link
                to="/customers/$customerId/measurements"
                params={{ customerId: customer.id }}
                // Start from the visit on screen, not always the newest.
                search={activeMeasurement ? { from: activeMeasurement.id } : {}}
              />
            }
          >
            <Ruler className="h-4 w-4" />
            {activeMeasurement ? 'Update measurements' : 'Add measurements'}
          </Button>
          {activeMeasurement && (
            <Button
              variant="outline"
              onClick={handlePrint}
              disabled={isPrinting}
            >
              <PrinterIcon className="h-4 w-4" />
              Print measurements
            </Button>
          )}
          <Button
            variant="outline"
            nativeButton={false}
            render={
              <Link
                to="/customers/$customerId/edit"
                params={{ customerId: customer.id }}
              />
            }
          >
            <PencilIcon className="h-4 w-4" />
            Edit
          </Button>
        </div>
      </div>

      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2.5 flex items-center gap-1.5">
          <Receipt className="h-3.5 w-3.5" />
          Invoices
        </h3>
        {customerInvoices.length === 0 ? (
          <div className="rounded-lg border border-border/60 bg-card p-4 text-center text-sm text-muted-foreground">
            No invoices on file for this customer.
          </div>
        ) : (
          <div className="rounded-xl border border-border/60 bg-card shadow-sm">
            <p className="px-3 py-2 text-xs text-muted-foreground">
              Totals and balances cover the whole invoice, including orders for
              family or friends.
            </p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Invoice</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Invoice total</TableHead>
                  <TableHead>Shared invoice balance</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {customerInvoices.map((invoice) => (
                  <TableRow key={invoice.id}>
                    <TableCell className="font-medium">
                      <Link
                        to="/invoices/$invoiceId"
                        params={{ invoiceId: invoice.id }}
                        className="font-mono text-info hover:underline"
                      >
                        {invoiceReference(invoice.kind, invoice.invoiceNumber)}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {invoice.invoiceDate.toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      {CURRENCY} {invoice.totalPrice.toFixed(2)}
                    </TableCell>
                    <TableCell>
                      {CURRENCY} {invoice.balanceDue.toFixed(2)}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          invoice.paymentStatus === 'paid'
                            ? 'default'
                            : invoice.paymentStatus === 'partial'
                              ? 'secondary'
                              : 'destructive'
                        }
                        className="capitalize"
                      >
                        {invoice.paymentStatus}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      {customer.measurements.length === 0 ? (
        <div className="rounded-lg border border-warning/30 bg-warning/10 p-4 text-center">
          <ShieldAlert className="mx-auto h-8 w-8 text-warning" />
          <p className="mt-2 text-sm font-medium text-warning">
            No measurements on file
          </p>
          <p className="text-xs text-foreground mt-1">
            This customer doesn't have any measurement records recorded yet.
          </p>
          <Button
            size="sm"
            className="mt-3"
            nativeButton={false}
            render={
              <Link
                to="/customers/$customerId/measurements"
                params={{ customerId: customer.id }}
              />
            }
          >
            <Ruler className="h-4 w-4" />
            Add measurements
          </Button>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Measurement history selectors */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2.5 flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5" />
              Measurement Records
            </h3>
            <div className="flex flex-wrap gap-2 border-b border-border/40 pb-3">
              {customer.measurements.map((m, idx) => (
                <button
                  type="button"
                  key={m.id}
                  aria-pressed={activeMeasurement?.id === m.id}
                  onClick={() => setSelectedMeasurementId(m.id)}
                  className={cn(
                    'px-3 py-2 text-xs font-medium rounded-md whitespace-nowrap transition-all duration-150 border',
                    activeMeasurement?.id === m.id
                      ? 'bg-info text-info-foreground border-info shadow-sm'
                      : 'bg-card hover:bg-muted text-muted-foreground border-border/60 hover:text-foreground',
                  )}
                >
                  <span className="block font-mono">{m.readableId}</span>
                  {idx === 0 ? (
                    <span className="flex items-center gap-1">
                      <Sparkles className="h-3 w-3" />
                      Current
                    </span>
                  ) : (
                    `Previous #${customer.measurements.length - idx}`
                  )}{' '}
                  ({new Date(m.date).toLocaleDateString()})
                </button>
              ))}
            </div>
          </div>

          {activeMeasurement && (
            <div className="@container animate-in fade-in slide-in-from-bottom-2 duration-200">
              <div className="grid gap-5 @2xl:grid-cols-2 @6xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <div className="order-2 space-y-6 @2xl:order-1">
                  {/* Record-level choices, not lengths: what was
                      measured and how to cut it. Legacy snapshots
                      predate them and simply show nothing here. */}
                  {(activeMeasurement.type ?? activeMeasurement.fit) && (
                    <StyleSection title="Record Details">
                      <MetricItem
                        label="Type"
                        value={activeMeasurement.type ?? undefined}
                      />
                      <MetricItem
                        label="Fit"
                        value={activeMeasurement.fit ?? undefined}
                      />
                    </StyleSection>
                  )}
                  {MEASUREMENT_GROUPS.map((group) => {
                    const fields = fieldsInGroup(group.id)
                    return (
                      <StyleSection key={group.id} title={group.title}>
                        {fields.map((field) => (
                          <MetricItem
                            key={field.name}
                            label={field.label}
                            value={
                              measurementValue(activeMeasurement, field) ??
                              undefined
                            }
                            onHover={() => setHoveredField(field.name)}
                            onLeave={() => setHoveredField(null)}
                          />
                        ))}
                      </StyleSection>
                    )
                  })}
                </div>

                <aside className="order-1 h-fit rounded-xl border border-border/60 bg-card p-4 shadow-sm @2xl:order-2 @2xl:sticky @2xl:top-4">
                  <ThobDiagram
                    activeField={hoveredField}
                    values={activeMeasurement}
                    onSelectField={(name) => setHoveredField(name)}
                  />
                  <p className="mt-1 text-center text-xs text-muted-foreground">
                    Hover a measurement to locate it on the thobe sheet.
                  </p>
                </aside>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function MetricItem({
  label,
  value,
  onHover,
  onLeave,
}: {
  label: string
  value?: string | number
  onHover?: () => void
  onLeave?: () => void
}) {
  const empty = value === undefined || value === ''
  return (
    <div
      className={cn(
        'flex flex-col border-b border-border/30 pb-2 transition-colors',
        'hover:border-info/60',
      )}
      // Empty rows hover too: the sheet draws a ghost where the value would
      // sit, showing where that measurement is taken.
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
    >
      <span className="text-xs text-muted-foreground font-medium">{label}</span>
      <span
        className="text-sm font-semibold text-foreground mt-0.5"
        data-empty={empty ? '' : undefined}
        dir="ltr"
      >
        {/* Non-breaking space: holds the value line's height so an empty
            slot occupies exactly the same box as a recorded one. */}
        {empty ? '\u00A0' : formatMeasurement(value)}
      </span>
    </div>
  )
}

function StyleSection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  // Filters out null values so we don't render empty containers
  const validChildren = React.Children.toArray(children).filter(Boolean)
  if (validChildren.length === 0) return null

  return (
    <div className="rounded-xl border border-border/60 bg-card p-4.5 shadow-sm space-y-3">
      <h4 className="text-xs font-bold uppercase tracking-wider text-info flex items-center gap-1.5 pb-2 border-b border-border/30">
        <Ruler className="h-3.5 w-3.5" />
        {title}
      </h4>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3.5 sm:grid-cols-3">
        {children}
      </div>
    </div>
  )
}
