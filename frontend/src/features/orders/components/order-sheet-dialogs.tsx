import { useState, useSyncExternalStore } from 'react'
import { PrinterIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useRecordSheetPrints } from '../hooks/use-record-sheet-prints'
import {
  PRINT_TOAST,
  closeQuestion,
  currentQuestion,
  printOrderSheets,
  subscribeToQuestions,
} from '../lib/order-sheets'
import type { SheetQuestion } from '../lib/order-sheets'

/** "ORD-1, ORD-2 and 6 more" */
function orderList(orders: { orderNumber: number }[]) {
  const shown = orders.slice(0, 6).map((order) => `ORD-${order.orderNumber}`)
  const rest = orders.length - shown.length
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ')
}

/**
 * The questions around printing order sheets (see `lib/order-sheets.ts`), one
 * at a time. Mounted once, around every page.
 */
export function OrderSheetDialogs() {
  const question = useSyncExternalStore(subscribeToQuestions, currentQuestion)
  // Kept on screen while the dialog fades out, so it doesn't empty first.
  const [shown, setShown] = useState(question)
  if (question && question !== shown) setShown(question)

  return (
    <Dialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open && question) closeQuestion(question)
      }}
    >
      <DialogContent>
        {shown?.kind === 'confirm' && (
          <ConfirmPrinted
            key={shown.orders.map((order) => order.orderNumber).join()}
            question={shown}
          />
        )}
        {shown?.kind === 'warn' && <WarnUnprinted question={shown} />}
        {shown?.kind === 'offer' && <OfferPrint question={shown} />}
      </DialogContent>
    </Dialog>
  )
}

type Asked<TKind extends SheetQuestion['kind']> = Extract<
  SheetQuestion,
  { kind: TKind }
>

function ConfirmPrinted({ question }: { question: Asked<'confirm'> }) {
  const record = useRecordSheetPrints()
  const [reprinting, setReprinting] = useState(false)
  const busy = record.isPending || reprinting

  const confirm = async () => {
    const pending = record.mutateAsync(question.orders)
    toast.promise(pending, {
      loading: 'Saving...',
      success:
        question.orders.length === 1
          ? 'Sheet marked as printed.'
          : `${question.orders.length} orders marked as printed.`,
      error: 'Could not mark the sheets as printed. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
    closeQuestion(question)
  }

  const printAgain = async () => {
    const pending = question.reprint()
    toast.promise(pending, PRINT_TOAST)
    setReprinting(true)
    try {
      await pending
      // The reprint asks its own question; a failed one leaves this open.
      closeQuestion(question)
    } catch {
      return
    } finally {
      setReprinting(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Did the sheets print correctly?</DialogTitle>
        <DialogDescription>
          {orderList(question.orders)}. Until you confirm, they stay in the To
          print list.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => closeQuestion(question)}
        >
          No, Not Printed
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void printAgain()}
        >
          Print Again
        </Button>
        <Button disabled={busy} onClick={() => void confirm()}>
          Yes, Printed
        </Button>
      </DialogFooter>
    </>
  )
}

function WarnUnprinted({ question }: { question: Asked<'warn'> }) {
  const { order, answer } = question
  const label = `ORD-${order.orderNumber}`
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {order.sheetStatus === 'changed'
            ? `${label} changed after its sheet was printed`
            : `${label}'s sheet hasn't been printed`}
        </DialogTitle>
        <DialogDescription>
          {order.sheetStatus === 'changed'
            ? 'The workshop may be working from old details. Print the new sheet before moving this order on.'
            : 'The workshop has no sheet to work from. Print it before moving this order on.'}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" onClick={() => closeQuestion(question)}>
          Cancel
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            answer(true)
            closeQuestion(question)
          }}
        >
          Continue Anyway
        </Button>
        <PrintButton question={question} orderIds={[order.id]}>
          Print Now
        </PrintButton>
      </DialogFooter>
    </>
  )
}

function OfferPrint({ question }: { question: Asked<'offer'> }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Print the order sheets for INV-{question.invoiceNumber}?
        </DialogTitle>
        <DialogDescription>
          {orderList(question.orders)}. The workshop needs these before it can
          start. If you skip this, they wait in the To print list.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" onClick={() => closeQuestion(question)}>
          Later
        </Button>
        <PrintButton
          question={question}
          orderIds={question.orders.map((order) => order.id)}
        >
          Print Sheets
        </PrintButton>
      </DialogFooter>
    </>
  )
}

function PrintButton({
  question,
  orderIds,
  children,
}: {
  question: SheetQuestion
  orderIds: string[]
  children: string
}) {
  return (
    <Button
      onClick={() => {
        const pending = printOrderSheets(orderIds)
        closeQuestion(question)
        toast.promise(pending, PRINT_TOAST)
      }}
    >
      <PrinterIcon />
      {children}
    </Button>
  )
}
