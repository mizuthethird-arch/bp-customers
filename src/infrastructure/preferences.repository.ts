import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './customers.repository.js';

export interface Preferences {
  notify_ready: boolean;
  preferred_payment: 'at_pickup' | 'card';
  language: 'es' | 'gl';
  allergen_filter: string[];
}

export const DEFAULT_PREFERENCES: Preferences = {
  notify_ready: true,
  preferred_payment: 'at_pickup',
  language: 'es',
  allergen_filter: [],
};

export async function readPreferences(
  db: Db,
  venueId: string,
  userId: string,
  lock = false,
): Promise<Preferences | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT notify_ready, preferred_payment, language, allergen_filter FROM customer_preferences
      WHERE venue_id = ? AND user_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [venueId, userId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  const filter = row['allergen_filter'] as string[] | string;
  return {
    notify_ready: row['notify_ready'] === 1,
    preferred_payment: row['preferred_payment'] as Preferences['preferred_payment'],
    language: row['language'] as Preferences['language'],
    allergen_filter: typeof filter === 'string' ? (JSON.parse(filter) as string[]) : filter,
  };
}

/** Inserts or replaces the preferences of one customer of a venue. */
export async function savePreferences(db: Db, venueId: string, userId: string, next: Preferences): Promise<void> {
  await db.query(
    `INSERT INTO customer_preferences (venue_id, user_id, notify_ready, preferred_payment, language, allergen_filter)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE notify_ready = VALUES(notify_ready), preferred_payment = VALUES(preferred_payment),
       language = VALUES(language), allergen_filter = VALUES(allergen_filter)`,
    [venueId, userId, next.notify_ready, next.preferred_payment, next.language, JSON.stringify(next.allergen_filter)],
  );
}
