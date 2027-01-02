import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { PencilIcon, Trash2Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CURRENCY } from '@/lib/currency'
import { StaffName } from '@/features/users/components/staff-name'
import type { ReturnContext } from '@/features/returns/types/returns'
import type { InvoicePayment } from '../types/invoice-detail'
import { CorrectPaymentDialog } from './correct-payment-dialog'
import type { PaymentCorrectionTarget } from './correct-payment-dialog'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

export function InvoicePaymentHistory({
  payments,
  refunds,
  invoiceId,
  balanceDue = 0,
  canCorrect = false,
}: {
  payments: InvoicePayment[]
  refunds: ReturnContext['refunds']
  invoiceId?: string
  balanceDue?: number
  /** Show a manager's edit/remove actions on payment rows. */
  canCorrect?: boolean
}) {
  const [target, setTarget] = useState<PaymentCorrectionTarget | null>(null)
  const correctable = canCorrect && invoiceId !== undefined
  const transactions = [
    ...payments.map((payment) => ({
      payment,
      id: payment.id,
      type: 'Payment',
      date: payment.paidAt,
      method: payment.paymentType ?? '—',
      amount: payment.amount,
      branch: payment.branchName,
      orderId: payment.orderId,
      description: 'Invoice payment',
      recordedBy: payment.recordedBy,
    })),
    ...refunds.map((refund) => ({
      payment: null,
      id: refund.id,
      type: 'Refund',
      date: refund.createdAt,
      method: refund.giftCardCode
        ? `Gift card ${refund.giftCardCode}`
        : refund.paymentType,
      amount: -refund.amount,
      branch: refund.branchName,
      orderId: null,
      description: refund.reason,
      recordedBy: refund.createdBy,
    })),
  ].sort(
    (a, b) =>
      Date.parse(a.date) - Date.parse(b.date) || a.id.localeCompare(b.id),
  )

  return (
    <>
      <Table aria-label="Payments and refunds">
        <TableHeader>
          <TableRow>
            <TableHead>Date</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Method</TableHead>
            <TableHead>Branch</TableHead>
            <TableHead>Details</TableHead>
            <TableHead>Recorded by</TableHead>
            <TableHead className="text-end">Amount</TableHead>
            {correctable && (
              <TableHead className="w-0">
                <span className="sr-only">Actions</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {transactions.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={correctable ? 8 : 7}
                className="text-muted-foreground"
              >
                No payments or refunds recorded.
              </TableCell>
            </TableRow>
          )}
          {transactions.map((transaction) => (
            <TableRow
              key={`${transaction.type}-${transaction.id}`}
              id={
                transaction.type === 'Refund'
                  ? `refund-${transaction.id}`
                  : undefined
              }
              className="scroll-mt-4 target:bg-accent"
            >
              <TableCell>
                {new Date(transaction.date).toLocaleString()}
              </TableCell>
              <TableCell>{transaction.type}</TableCell>
              <TableCell className="capitalize">{transaction.method}</TableCell>
              <TableCell>{transaction.branch ?? '—'}</TableCell>
              <TableCell>
                {transaction.orderId ? (
                  <Link
                    to="/orders/$orderId"
                    params={{ orderId: transaction.orderId }}
                    className="text-info hover:underline"
                  >
                    View order
                  </Link>
                ) : (
                  <span className="text-muted-foreground">
                    {transaction.description}
                  </span>
                )}
              </TableCell>
              <TableCell>
                <StaffName userId={transaction.recordedBy} />
              </TableCell>
              <TableCell className="text-end font-medium tabular-nums">
                {currencyFormatter.format(transaction.amount)}
              </TableCell>
              {correctable && (
                <TableCell className="whitespace-nowrap">
                  {transaction.payment && (
                    <div className="flex justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Correct payment"
                        onClick={() =>
                          setTarget({
                            payment: transaction.payment,
                            mode: 'edit',
                          })
                        }
                      >
                        <PencilIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Remove payment"
                        onClick={() =>
                          setTarget({
                            payment: transaction.payment,
                            mode: 'remove',
                          })
                        }
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {correctable && (
        <CorrectPaymentDialog
          invoiceId={invoiceId}
          balanceDue={balanceDue}
          target={target}
          onClose={() => setTarget(null)}
        />
      )}
    </>
  )
}
