import type { RowDataPacket } from 'mysql2/promise';
import type { DataRequestKind, DataRequestStatus } from '../domain/data-request.js';
import type { Db } from './customers.repository.js';

export interface DataRequest {
  id: string;
  kind: DataRequestKind;
  status: DataRequestStatus;
  customer_name: string | null;
  requested_at: string;
  due_at: string;
  resolved_at: string | null;
  note: string | null;
}

export interface StoredRequest extends DataRequest {
  user_id: string;
}

const iso = (value: unknown): string | null => (value === null ? null : (value as Date).toISOString());

const toRequest = (row: RowDataPacket): StoredRequest => ({
  id: String(row['id']),
  user_id: String(row['user_id']),
  kind: row['kind'] as DataRequestKind,
  status: row['status'] as DataRequestStatus,
  customer_name: row['customer_name'] === null ? null : String(row['customer_name']),
  requested_at: iso(row['requested_at']) as string,
  due_at: iso(row['due_at']) as string,
  resolved_at: iso(row['resolved_at']),
  note: row['note'] === null ? null : String(row['note']),
});

/** What a request shows outside the service: no user id. */
export const publicView = (request: StoredRequest): DataRequest => ({
  id: request.id,
  kind: request.kind,
  status: request.status,
  customer_name: request.customer_name,
  requested_at: request.requested_at,
  due_at: request.due_at,
  resolved_at: request.resolved_at,
  note: request.note,
});

export async function insertRequest(
  db: Db,
  request: {
    id: string;
    venueId: string;
    userId: string;
    kind: DataRequestKind;
    status: DataRequestStatus;
    name: string | null;
    dueAt: Date;
  },
): Promise<void> {
  await db.query(
    'INSERT INTO data_requests (id, venue_id, user_id, kind, status, customer_name, due_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [request.id, request.venueId, request.userId, request.kind, request.status, request.name, request.dueAt],
  );
}

export async function readRequest(db: Db, venueId: string, id: string, lock = false): Promise<StoredRequest | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT * FROM data_requests WHERE venue_id = ? AND id = ?${lock ? ' FOR UPDATE' : ''}`,
    [venueId, id],
  );
  return rows[0] ? toRequest(rows[0]) : null;
}

export async function listRequests(db: Db, venueId: string, status?: DataRequestStatus): Promise<StoredRequest[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT * FROM data_requests WHERE venue_id = ?${status === undefined ? '' : ' AND status = ?'} ORDER BY requested_at DESC, id DESC`,
    status === undefined ? [venueId] : [venueId, status],
  );
  return rows.map(toRequest);
}

/** The request of this kind the customer still has open, newest first. */
export async function findOpenRequest(
  db: Db,
  venueId: string,
  userId: string,
  kind: DataRequestKind,
): Promise<StoredRequest | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT * FROM data_requests WHERE venue_id = ? AND user_id = ? AND kind = ?
        AND status IN ('pending', 'waiting', 'processing') ORDER BY requested_at DESC LIMIT 1 FOR UPDATE`,
    [venueId, userId, kind],
  );
  return rows[0] ? toRequest(rows[0]) : null;
}

export async function setStatus(
  db: Db,
  id: string,
  status: DataRequestStatus,
  closing: { by?: string | null; note?: string | null } = {},
): Promise<void> {
  const closed = status === 'done' || status === 'rejected';
  await db.query(
    'UPDATE data_requests SET status = ?, resolved_at = ?, resolved_by = COALESCE(?, resolved_by), note = COALESCE(?, note) WHERE id = ?',
    [status, closed ? new Date() : null, closing.by ?? null, closing.note ?? null, id],
  );
}

/** The erasure requests that wait for an order to end. */
export async function waitingErasures(db: Db, venueId: string): Promise<StoredRequest[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT * FROM data_requests WHERE venue_id = ? AND kind = 'erasure' AND status = 'waiting' ORDER BY requested_at",
    [venueId],
  );
  return rows.map(toRequest);
}

export async function addReply(db: Db, requestId: string, service: string): Promise<void> {
  await db.query('INSERT IGNORE INTO erasure_replies (request_id, service) VALUES (?, ?)', [requestId, service]);
}

export async function repliedServices(db: Db, requestId: string): Promise<string[]> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT service FROM erasure_replies WHERE request_id = ?', [
    requestId,
  ]);
  return rows.map((row) => String(row['service']));
}

export async function insertExportLink(
  db: Db,
  link: { tokenHash: Buffer; requestId: string; storageKey: string; expiresAt: Date },
): Promise<void> {
  await db.query('INSERT INTO export_links (token_hash, request_id, storage_key, expires_at) VALUES (?, ?, ?, ?)', [
    link.tokenHash,
    link.requestId,
    link.storageKey,
    link.expiresAt,
  ]);
}

export interface OpenLink {
  requestId: string;
  storageKey: string;
}

/** The link a token opens, if unused and not expired, locked until the transaction ends. */
export async function findOpenLink(db: Db, tokenHash: Buffer, at: Date): Promise<OpenLink | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT request_id, storage_key FROM export_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? FOR UPDATE',
    [tokenHash, at],
  );
  return rows[0] ? { requestId: String(rows[0]['request_id']), storageKey: String(rows[0]['storage_key']) } : null;
}

export async function markLinkUsed(db: Db, tokenHash: Buffer, at: Date): Promise<void> {
  await db.query('UPDATE export_links SET used_at = ? WHERE token_hash = ?', [at, tokenHash]);
}

/** Links that expired unused: their request is closed and the file can go. */
export async function expiredLinks(db: Db, at: Date): Promise<(OpenLink & { tokenHash: Buffer })[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT token_hash, request_id, storage_key FROM export_links WHERE used_at IS NULL AND expires_at <= ?',
    [at],
  );
  return rows.map((row) => ({
    tokenHash: row['token_hash'] as Buffer,
    requestId: String(row['request_id']),
    storageKey: String(row['storage_key']),
  }));
}

/**
 * Takes the personal data of an account out of customers: the name, phone, email and account link of the customer,
 * the usual items, the preferences and the consents. The count of orders stays.
 */
export async function eraseOwnData(db: Db, venueId: string, userId: string): Promise<void> {
  await db.query(
    `DELETE i FROM customer_items i JOIN customers c ON c.id = i.customer_id WHERE c.venue_id = ? AND c.user_id = ?`,
    [venueId, userId],
  );
  await db.query(
    'UPDATE customers SET name = NULL, phone_hash = NULL, phone_last3 = NULL, email = NULL, user_id = NULL WHERE venue_id = ? AND user_id = ?',
    [venueId, userId],
  );
  await db.query('DELETE FROM customer_preferences WHERE venue_id = ? AND user_id = ?', [venueId, userId]);
  await db.query('DELETE FROM consents WHERE venue_id = ? AND user_id = ?', [venueId, userId]);
  await db.query('UPDATE data_requests SET customer_name = NULL WHERE venue_id = ? AND user_id = ?', [venueId, userId]);
}
