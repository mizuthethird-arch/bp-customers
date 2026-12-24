export type DataRequestKind = 'access' | 'erasure';
export type DataRequestStatus = 'pending' | 'waiting' | 'processing' | 'done' | 'rejected';

/** A customer has 30 days to be answered. */
export const DUE_DAYS = 30;

/** An export link works once and for 7 days. */
export const EXPORT_LINK_DAYS = 7;

/** The services that must answer erasure.done before an erasure is closed. */
export const REPLIERS = ['ordering', 'payments', 'notify', 'growth', 'booking', 'channels'] as const;

const OPEN_ORDER_STATUSES = new Set(['new', 'preparing', 'ready', 'open']);

/** True while some order of the customer is still being prepared or served. */
export const hasOpenOrder = (orders: { status: string }[]): boolean =>
  orders.some((order) => OPEN_ORDER_STATUSES.has(order.status));

export const dueAt = (from: Date): Date => new Date(from.getTime() + DUE_DAYS * 24 * 60 * 60 * 1000);

export const linkExpiresAt = (from: Date): Date => new Date(from.getTime() + EXPORT_LINK_DAYS * 24 * 60 * 60 * 1000);

/** Whether the owner may close a request with this status: any open access, only a rejection for an erasure not started. */
export function mayResolve(kind: DataRequestKind, status: DataRequestStatus, to: 'done' | 'rejected'): boolean {
  if (kind === 'access') return status === 'pending' || status === 'processing';
  return to === 'rejected' && (status === 'pending' || status === 'waiting');
}
