import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronDownIcon, PencilIcon, Trash2Icon } from 'lucide-react'
import { PermissionGuard } from '@/components/permission-guard'
import { RowActions } from '@/components/data-table/row-actions'
import { Button } from '@/components/ui/button'
import { StaffName } from '@/features/users/components/staff-name'
import { RefundPendingCreditAction } from '@/features/returns/components/returns-panel'
import type { ReturnContext } from '@/features/returns/types/returns'
import { CURRENCY } from '@/lib/currency'
import { cn } from '@/lib/utils'
import { formatVatPercent } from '../lib/invoice-pricing'
import { formatDay, plainAmount } from '../lib/invoice-overview'
import type { InvoiceDetail } from '../types/invoice-detail'
import { CorrectPaymentDialog } from './correct-payment-dialog'
import type { PaymentCorrectionTarget } from './correct-payment-dialog'

function headline({ totals }: InvoiceDetail) {
  if (totals.refundDue > 0)
    return { label: 'Refund due', amount: totals.refundDue }
  if (totals.balanceDue > 0)
    return { label: 'Balance due', amount: totals.balanceDue }
  return totals.netTotal > 0
    ? { label: 'Paid in full', amount: totals.netTotal }
    : { label: 'Nothing to pay', amount: 0 }
}

/**
 * What is owed, and every sum behind it. Read down, the rows add up: the
 * total, less credits and payments, plus refunds, is the amount at the top.
 */
export function InvoiceBalanceCard({
  detail,
  adjustments,
  canCorrect,
  paymentIsNext,
  onRecordPayment,
}: {
  detail: InvoiceDetail
  adjustments: ReturnContext | undefined
  /** Show a manager's correct/remove actions on payments. */
  canCorrect: boolean
  /** Nothing is left to do but take the money, so the button leads. */
  paymentIsNext: boolean
  onRecordPayment: () => void
}) {
  const [target, setTarget] = useState<PaymentCorrectionTarget | null>(null)
  const { totals } = detail
  const { label, amount } = headline(detail)
  const transactions = [
    ...detail.payments.map((payment) => ({
      kind: 'payment' as const,
      at: payment.paidAt,
      ...payment,
    })),
    ...(adjustments?.refunds ?? []).map((refund) => ({
      kind: 'refund' as const,
      at: refund.createdAt,
      ...refund,
    })),
  ].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id),
  )

  return (
    <section
      aria-labelledby="invoice-balance-heading"
      className="rounded-xl border bg-card p-5 text-sm shadow-sm"
    >
      <h2 id="invoice-balance-heading" className="text-muted-foreground">
        {label}
      </h2>
      <p className="text-3xl leading-tight font-semibold tracking-tight tabular-nums">
        <span className="text-sm font-medium tracking-normal text-muted-foreground">
          {CURRENCY}
        </span>{' '}
        {plainAmount(amount)}
      </p>

      {totals.balanceDue > 0 && (
        <PermissionGuard method="POST" path="/invoices/:id/payments">
          <Button
            size="lg"
            variant={paymentIsNext ? 'default' : 'outline'}
            className="mt-4 w-full"
            onClick={onRecordPayment}
          >
            Record payment
          </Button>
        </PermissionGuard>
      )}
      {totals.refundDue > 0 && (
        <div className="mt-4 [&>button]:w-full">
          <RefundPendingCreditAction
            invoiceId={detail.id}
            context={adjustments}
          />
        </div>
      )}

      <dl className="mt-4 space-y-2 border-t pt-4">
        <Row label="Total" value={totals.total} className="font-semibold" />
        <Row
          label={`Includes ${formatVatPercent(totals.vatRate)}% VAT`}
          value={totals.vat}
          className="-mt-1 text-xs text-muted-foreground"
        />
        {detail.hasAdjustments && (
          <>
            <Row label="Return credits" value={-totals.amountCredited} />
            <Row label="After credits" value={totals.netTotal} />
          </>
        )}
        {totals.giftCardRedeemed > 0 && (
          <Row label="Paid by gift card" value={-totals.giftCardRedeemed} />
        )}
      </dl>

      {transactions.length > 0 && (
        <ul aria-label="Payments and refunds" className="mt-3 space-y-3">
          {transactions.map((entry) => {
            const refund = entry.kind === 'refund'
            return (
              <li
                key={`${entry.kind}-${entry.id}`}
                id={refund ? `refund-${entry.id}` : undefined}
                className="flex scroll-mt-4 items-start justify-between gap-2 rounded target:bg-accent"
              >
                <div className="min-w-0">
                  <div>
                    <span className="capitalize">
                      {refund
                        ? `Refund, ${entry.giftCardCode ? 'gift card' : entry.paymentType}`
                        : (entry.paymentType ?? 'Payment')}
                    </span>
                    {refund && entry.giftCardCode && ` ${entry.giftCardCode}`}{' '}
                    <time
                      dateTime={entry.at}
                      title={new Date(entry.at).toLocaleString()}
                      className="text-xs text-muted-foreground"
                    >
                      {formatDay(entry.at)}
                    </time>
                  </div>
                  {refund && (
                    <div className="text-xs text-muted-foreground">
                      {entry.reason}
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    <StaffName
                      userId={refund ? entry.createdBy : entry.recordedBy}
                    />
                    {!refund && entry.orderId && (
                      <>
                        {' · '}
                        <Link
                          to="/orders/$orderId"
                          params={{ orderId: entry.orderId }}
                          className="text-info hover:underline"
                        >
                          View order
                        </Link>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center tabular-nums">
                  {!refund && canCorrect && (
                    <RowActions
                      label="Payment actions"
                      className="-my-1.5"
                      items={[
                        {
                          label: 'Correct payment',
                          icon: PencilIcon,
                          onClick: () =>
                            setTarget({ payment: entry, mode: 'edit' }),
                        },
                        {
                          label: 'Remove payment',
                          icon: Trash2Icon,
                          destructive: true,
                          onClick: () =>
                            setTarget({ payment: entry, mode: 'remove' }),
                        },
                      ]}
                    />
                  )}
                  {refund
                    ? `+${plainAmount(entry.amount)}`
                    : plainAmount(-entry.amount)}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <PriceBreakdown detail={detail} />
      {canCorrect && (
        <CorrectPaymentDialog
          invoiceId={detail.id}
          balanceDue={totals.balanceDue}
          target={target}
          onClose={() => setTarget(null)}
        />
      )}
    </section>
  )
}

function PriceBreakdown({ detail: { totals } }: { detail: InvoiceDetail }) {
  const prepaid = totals.prepaidAmount ?? 0
  const round = (value: number) => Math.round(value * 100) / 100
  const optional = (label: ReactNode, value: number | undefined) =>
    value ? <Row label={label} value={value} /> : null
  return (
    <details className="group mt-3">
      <summary className="flex cursor-pointer list-none items-center gap-1 rounded text-xs font-medium text-info focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Price breakdown
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3.5 transition-transform group-open:rotate-180"
        />
      </summary>
      <dl className="mt-3 space-y-1.5 text-xs text-muted-foreground">
        <Row label="Subtotal (incl. VAT)" value={totals.subtotal} />
        {optional(
          totals.discountUnit === 'percent'
            ? `Discount (${totals.discount}%)`
            : 'Discount',
          -totals.discountAmount,
        )}
        {optional('Gift cards sold', totals.giftCardSales)}
        {optional('Delivery charge (incl. VAT)', totals.deliveryCharge)}
        {optional('Urgent charges (incl. VAT)', totals.urgentCharge)}
        <Row
          label={prepaid > 0 ? 'Total excluding new VAT' : 'Total without VAT'}
          value={round(totals.total - totals.vat)}
        />
        {prepaid > 0 && (
          <>
            {/* Redeemed voucher value was already taxed when it was issued. */}
            <Row label="Gift-card value already taxed" value={prepaid} />
            <Row
              label="Taxable amount"
              value={round(totals.total - prepaid - totals.vat)}
            />
          </>
        )}
        <Row
          label={`VAT (${formatVatPercent(totals.vatRate)}%)`}
          value={totals.vat}
        />
        {totals.salesAmount != null && (
          <Row
            label="Merchandise sales (excl. VAT)"
            value={totals.salesAmount}
          />
        )}
        {totals.cashRefunded + totals.giftCardRefunded > 0 && (
          <Row
            label="Net paid (all methods)"
            value={totals.netAmountPaid + totals.netGiftCardRedeemed}
          />
        )}
      </dl>
    </details>
  )
}

function Row({
  label,
  value,
  className,
}: {
  label: ReactNode
  value: number
  className?: string
}) {
  return (
    <div className={cn('flex justify-between gap-4', className)}>
      <dt>{label}</dt>
      <dd className="shrink-0 tabular-nums">{plainAmount(value)}</dd>
    </div>
  )
}
