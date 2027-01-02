import { apiClient } from '@/lib/api'
import { toApiSearchParams } from '@/lib/list-params'
import { printHtmlDocument } from '@/lib/print-document'
import type { ListResponse } from '@/hooks/use-list-query'
import { presetFilters, presetSort } from '@/lib/table-presets'
import type { ExtendedColumnFilter } from '@/types/data-table'
import { TO_PRINT_PRESET } from './order-presets'
import type { Order } from '../types/orders'

/**
 * Production sheets: which orders still need one, and the questions that go
 * with printing them. A browser can't say whether paper came out or the print
 * dialog was cancelled, so a sheet counts as printed only once staff confirm
 * it.
 *
 * The questions live in this store rather than in the components that ask them:
 * a print starts from table rows, dialogs and forms that may be gone by the
 * time it is answered. `OrderSheetDialogs`, mounted once around the app's
 * pages, shows them.
 */

/** The most orders one print covers, as the server allows. */
export const MAX_SHEET_ORDERS = 50

/** One order on a printed sheet, as it was when the sheet was rendered. */
export interface SheetOrder {
  orderNumber: number
  version: string
}

type SheetSubject = Pick<
  Order,
  'id' | 'orderNumber' | 'sheetStatus' | 'sheetVersion' | 'status' | 'outcome'
>

/** An order still being made whose sheet is missing or out of date. */
export function needsSheet(order: SheetSubject): boolean {
  return (
    order.status === 'pending' &&
    order.outcome === 'active' &&
    (order.sheetStatus === 'not_printed' || order.sheetStatus === 'changed')
  )
}

/**
 * What staff read for an order's sheet. Null for a finished or closed order
 * that never had a current one, since nothing is waiting on it any more.
 */
export function sheetStatusLabel(order: SheetSubject): string | null {
  if (order.sheetStatus === 'printed') return 'Printed'
  if (order.sheetStatus === 'dismissed') return 'No reprint needed'
  if (order.sheetStatus === 'not_needed') return 'No sheet needed'
  if (!needsSheet(order)) return null
  return order.sheetStatus === 'changed' ? 'Changed since print' : 'Not printed'
}

/** The button saying a due sheet isn't needed, for a first sheet or a reprint. */
export const noSheetLabel = (order: Pick<Order, 'sheetStatus'>) =>
  order.sheetStatus === 'changed' ? 'No Reprint Needed' : 'No Sheet Needed'

export type SheetQuestion =
  /** Sheets were sent to the printer: did they come out? */
  | {
      kind: 'confirm'
      orders: SheetOrder[]
      reprint: () => Promise<void>
    }
  /** An order is being moved on without a current sheet. */
  | {
      kind: 'warn'
      order: SheetSubject
      answer: (proceed: boolean) => void
    }
  /** An invoice was just edited, and sheets already printed are out of date. */
  | { kind: 'offer'; orders: SheetSubject[]; invoiceNumber: number }

/** Asked one at a time, oldest first, so overlapping prints are each confirmed. */
let questions: SheetQuestion[] = []
const listeners = new Set<() => void>()

export function currentQuestion(): SheetQuestion | null {
  return questions.at(0) ?? null
}

export function subscribeToQuestions(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function setQuestions(next: SheetQuestion[]) {
  questions = next
  listeners.forEach((listener) => listener())
}

function ask(question: SheetQuestion) {
  setQuestions([...questions, question])
}

/** Closes a question, showing the next one waiting. */
export function closeQuestion(question: SheetQuestion) {
  // Closing an unanswered warning stops the move; its caller is waiting.
  if (question.kind === 'warn') question.answer(false)
  setQuestions(questions.filter((other) => other !== question))
}

export type OrderToPrint = Pick<Order, 'id' | 'orderNumber'>

/**
 * Prints the sheets of these orders, then asks whether they came out. Takes the
 * orders or a function that fetches them. Call it straight from the click handler:
 * iOS only opens the print tab inside the user's gesture (see
 * `printHtmlDocument`).
 */
export async function printOrderSheets(
  source: OrderToPrint[] | (() => Promise<OrderToPrint[]>),
): Promise<void> {
  let orders: SheetOrder[] = []
  let asked: OrderToPrint[] = []
  await printHtmlDocument(async () => {
    asked = Array.isArray(source) ? source : await source()
    const { data } = await apiClient.post<{
      html: string
      orders: SheetOrder[]
    }>('/orders/sheets', { orderIds: asked.map((order) => order.id) })
    orders = data.orders
    return data.html
  }, 'order sheets')
  // The same orders again: the queue may have moved on by then.
  const reprint = () => printOrderSheets(() => currentOrders(asked))
  ask({ kind: 'confirm', orders, reprint })
}

/**
 * These orders under the ids they have now: an invoice edit rebuilds its orders
 * under new ids, keeping their numbers. One the edit removed is left out.
 */
async function currentOrders(orders: OrderToPrint[]): Promise<OrderToPrint[]> {
  const search = toApiSearchParams<Order>({
    page: 1,
    perPage: MAX_SHEET_ORDERS,
    sorting: [],
    filters: orders.map(({ orderNumber }) => ({
      id: 'orderNumber',
      value: String(orderNumber),
      variant: 'number',
      operator: 'eq',
      filterId: String(orderNumber),
    })),
    joinOperator: 'or',
  })
  const { data } = await apiClient.get<ListResponse<Order>>(`/orders?${search}`)
  const byNumber = new Map(data.data.map((order) => [order.orderNumber, order]))
  return orders.flatMap(({ orderNumber }) => byNumber.get(orderNumber) ?? [])
}

/** Toast wording for a print started with `printOrderSheets`. */
export const PRINT_TOAST = {
  loading: 'Preparing the sheets...',
  success: 'Sheets sent to the print dialog.',
  error: (error: unknown) =>
    error instanceof Error && error.message.includes('pop-ups')
      ? error.message
      : 'Could not prepare the sheets. Please try again.',
}

async function fetchToPrint(
  extraRules: ExtendedColumnFilter<Order>[] = [],
): Promise<ListResponse<Order>> {
  const search = toApiSearchParams({
    page: 1,
    perPage: MAX_SHEET_ORDERS,
    sorting: presetSort(TO_PRINT_PRESET),
    filters: [...presetFilters(TO_PRINT_PRESET, new Date()), ...extraRules],
    joinOperator: 'and',
  })
  const { data } = await apiClient.get<ListResponse<Order>>(`/orders?${search}`)
  return data
}

/** The print queue emptied since the page counted it, e.g. on another device. */
export class NothingToPrintError extends Error {}

/** The orders at the front of the print queue, most pressing first. */
export async function nextToPrint(): Promise<Order[]> {
  const { data } = await fetchToPrint()
  if (data.length === 0) {
    throw new NothingToPrintError('Every order sheet has been printed.')
  }
  return data
}

/**
 * Offers to replace the printed sheets an invoice edit put out of date. Orders
 * never printed just wait in the queue, as after a new invoice. Only a prompt:
 * if it can't be shown, the orders are still in the print queue.
 */
export async function offerInvoiceSheets(invoiceId: string): Promise<void> {
  try {
    const { data: orders } = await fetchToPrint([
      {
        id: 'invoiceId',
        value: invoiceId,
        variant: 'text',
        operator: 'eq',
        filterId: 'invoiceId',
      },
      {
        id: 'sheetStatus',
        value: ['changed'],
        variant: 'multiSelect',
        operator: 'inArray',
        filterId: 'sheetStatus',
      },
    ])
    if (orders.length === 0) return
    ask({ kind: 'offer', orders, invoiceNumber: orders[0].invoiceNumber })
  } catch {
    return
  }
}

/**
 * Whether an order may move on. Asks first when its sheet is missing or out of
 * date; resolves false when staff stop to print it, or cancel.
 */
export function confirmWithoutSheet(order: SheetSubject): Promise<boolean> {
  if (!needsSheet(order)) return Promise.resolve(true)
  return new Promise((resolve) => ask({ kind: 'warn', order, answer: resolve }))
}
