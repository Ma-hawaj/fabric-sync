export type NotificationKind =
  'invoice_created' | 'invoice_updated' | 'invoice_ready' | 'manual_resend'
export interface NotificationSelectionInput {
  id: string
  previewVersion: string
  selectedMobiles: string[]
}
export interface NotificationCustomer {
  id: string
  name: string
  mobileNo: string
  enabled: boolean
}
export interface Recipient {
  id: string
  normalizedMobile: string
  customers: NotificationCustomer[]
  selected: boolean
  status: string
  errorMessage: string | null
}
export interface NotificationDraft {
  id: string
  invoiceId: string
  kind: NotificationKind
  state: string
  previewVersion: string
  artifactId: string | null
  canSend: boolean
  snapshot: {
    repairId?: string | null
    invoiceNumber: number
    invoiceKind?: 'sale' | 'repair'
    /** Set when the pickup notice goes out before every order is ready. */
    partialReadiness?: {
      readyOrderCount: number
      pendingOrderCount: number
    }
    body: string
    language: string
    exclusions: {
      mobile: string
      customers: NotificationCustomer[]
      excludedReason: string
    }[]
  }
  recipients: Recipient[]
}
export interface NotificationHistoryRow {
  id: string
  repairId?: string | null
  kind: NotificationKind
  state: string
  createdAt: string
  sendCount: number
  recipientCount: number
  queuedCount: number
  acceptedCount: number
  deliveredCount: number
  failedCount: number
  uncertainCount: number
  cancelledCount: number
}

export type AttentionStatus =
  | 'not_sent'
  | 'failed'
  | 'uncertain'
  | 'delayed'
  | 'queued'
  | 'accepted'
  | 'delivered'

export interface NotificationAttentionRow {
  requestId: string
  entityId: string
  reference: string
  invoiceId: string | null
  invoiceNumber: number | null
  giftCardId: string | null
  giftCardCode: string | null
  repairId: string | null
  orderId: string | null
  repairReason: string | null
  branchName: string | null
  // `customerId` is set only for a stored customer; a gift card recipient's
  // `id` is the card's, so it must not be linked as a customer.
  customers: {
    id: string
    customerId?: string | null
    name: string
    mobileNo: string
  }[]
  kind: 'invoice' | 'invoice_ready' | 'repair_ready' | 'gift_card'
  status: AttentionStatus
  eligible: boolean
  needsAttention: boolean
  waitingSince: string
  lastAttemptAt: string | null
  notificationId: string | null
  recipientCount: number
  queuedCount: number
  acceptedCount: number
  deliveredCount: number
  failedCount: number
  uncertainCount: number
  cancelledCount: number
  recipients: Recipient[]
  errorMessage: string | null
  previousVersion: {
    status: AttentionStatus
    recipients: Recipient[]
    errorMessage: string | null
  } | null
  /** Set when staff chose not to send this request. */
  dismissedAt: string | null
}

export interface NotificationAttentionSummary {
  total: number
  notSent: number
  failed: number
  uncertain: number
  delayed: number
}
