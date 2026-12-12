import type { StatusTone } from '@/components/status-badge'
import type { AttentionStatus, NotificationAttentionRow } from './types'

export const notificationTypeLabels: Record<
  NotificationAttentionRow['kind'],
  string
> = {
  invoice: 'Invoice send',
  invoice_ready: 'Ready',
  invoice_collected: 'Collected',
  repair_ready: 'Repair ready',
  gift_card: 'Gift card',
}

export const notificationTypeOptions = Object.entries(
  notificationTypeLabels,
).map(([value, label]) => ({ value, label }))

export const unsentNotificationLabels: Record<
  NotificationAttentionRow['kind'],
  string
> = {
  invoice: 'Invoice message outstanding',
  invoice_ready: 'Ready but not notified',
  invoice_collected: 'Collected but not thanked',
  repair_ready: 'Repair ready but not notified',
  gift_card: 'Gift card not sent',
}

export const attentionLabels: Record<AttentionStatus, string> = {
  not_sent: 'Not sent',
  failed: 'Failed',
  uncertain: 'Check delivery',
  delayed: 'Waiting too long',
  queued: 'Queued',
  accepted: 'Accepted by WhatsApp',
  delivered: 'Delivered',
}

export const attentionTones: Record<AttentionStatus, StatusTone> = {
  not_sent: 'warning',
  failed: 'danger',
  uncertain: 'warning',
  delayed: 'warning',
  queued: 'info',
  accepted: 'info',
  delivered: 'success',
}

export function attentionLabel(row: NotificationAttentionRow) {
  return row.status === 'not_sent' && row.previousVersion
    ? 'Updated version not sent'
    : attentionLabels[row.status]
}

export function needsDeliveryCheck(row: NotificationAttentionRow) {
  return (
    row.status === 'uncertain' || row.previousVersion?.status === 'uncertain'
  )
}

/** Dismissing doesn't cancel delivery, so it isn't offered while messages
 * are still queued (the server refuses it too). */
export function canDismiss(row: NotificationAttentionRow) {
  return row.needsAttention && row.queuedCount === 0
}
