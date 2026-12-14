import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './customers.repository.js';

export type ConsentKind = 'privacy' | 'marketing' | 'push';

export interface Consent {
  kind: ConsentKind;
  granted: boolean;
  policy_version: string;
  source: string;
  created_at: string;
}

export interface NewConsent {
  id: string;
  venueId: string;
  userId: string;
  kind: ConsentKind;
  granted: boolean;
  policyVersion: string;
  source: string;
}

export async function insertConsent(db: Db, consent: NewConsent): Promise<void> {
  await db.query(
    'INSERT INTO consents (id, venue_id, user_id, kind, granted, policy_version, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [consent.id, consent.venueId, consent.userId, consent.kind, consent.granted, consent.policyVersion, consent.source],
  );
}

const toConsent = (row: RowDataPacket): Consent => ({
  kind: row['kind'] as ConsentKind,
  granted: row['granted'] === 1,
  policy_version: String(row['policy_version']),
  source: String(row['source']),
  created_at: (row['created_at'] as Date).toISOString(),
});

export async function readConsent(db: Db, id: string): Promise<Consent> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM consents WHERE id = ?', [id]);
  return toConsent(rows[0] as RowDataPacket);
}

/** The latest record of each kind this customer answered, newest first. */
export async function latestConsents(db: Db, venueId: string, userId: string): Promise<Consent[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT c.* FROM consents c
      WHERE c.venue_id = ? AND c.user_id = ?
        AND c.created_at = (SELECT MAX(x.created_at) FROM consents x WHERE x.venue_id = c.venue_id AND x.user_id = c.user_id AND x.kind = c.kind)
      ORDER BY c.created_at DESC, c.id DESC`,
    [venueId, userId],
  );
  return rows.map(toConsent);
}

/** The id of the customers row of this account, or null when it never ordered. */
export async function customerIdOf(db: Db, venueId: string, userId: string): Promise<string | null> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT id FROM customers WHERE venue_id = ? AND user_id = ?', [
    venueId,
    userId,
  ]);
  return rows[0] === undefined ? null : String(rows[0]['id']);
}
