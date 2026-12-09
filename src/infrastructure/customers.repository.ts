import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export type Db = DbPool | PoolConnection;

export interface CustomerRow {
  id: string;
  user_id: string | null;
  name: string | null;
  phone_last3: string | null;
  email: string | null;
  first_order_at: Date;
  last_order_at: Date;
  orders_count: number;
}

export interface Match {
  userId: string | null;
  phoneHash: string | null;
  email: string | null;
}

export interface NewCustomer extends Match {
  id: string;
  venueId: string;
  name: string | null;
  phoneLast3: string | null;
  orderedAt: Date;
}

export interface ListFilter {
  venueId: string;
  kind?: 'account' | 'guest' | undefined;
  name?: string | undefined;
  last3?: string | undefined;
  after?: { lastOrderAt: Date; id: string } | undefined;
  limit: number;
}

const COLUMNS = 'id, user_id, name, phone_last3, email, first_order_at, last_order_at, orders_count';

function toCustomer(row: RowDataPacket): CustomerRow {
  return {
    id: String(row['id']),
    user_id: row['user_id'] === null ? null : String(row['user_id']),
    name: row['name'] === null ? null : String(row['name']),
    phone_last3: row['phone_last3'] === null ? null : String(row['phone_last3']),
    email: row['email'] === null ? null : String(row['email']),
    first_order_at: row['first_order_at'] as Date,
    last_order_at: row['last_order_at'] as Date,
    orders_count: Number(row['orders_count']),
  };
}

/** Finds the customer of an order by user id, then phone hash, then email, locking the rows. */
export async function findForUpdate(db: Db, venueId: string, match: Match): Promise<CustomerRow | null> {
  const keys: [string, string | null][] = [
    ['user_id', match.userId],
    ['phone_hash', match.phoneHash],
    ['email', match.email],
  ];
  for (const [column, value] of keys) {
    if (value === null) continue;
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT ${COLUMNS} FROM customers WHERE venue_id = ? AND ${column} = ? FOR UPDATE`,
      [venueId, value],
    );
    if (rows[0]) return toCustomer(rows[0]);
  }
  return null;
}

export async function insertCustomer(db: Db, customer: NewCustomer): Promise<void> {
  await db.query(
    `INSERT INTO customers
       (id, venue_id, user_id, name, phone_hash, phone_last3, email, first_order_at, last_order_at, orders_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [
      customer.id,
      customer.venueId,
      customer.userId,
      customer.name,
      customer.phoneHash,
      customer.phoneLast3,
      customer.email,
      customer.orderedAt,
      customer.orderedAt,
    ],
  );
}

/**
 * Counts one more order. Each key the customer does not have yet is filled only when no other customer
 * holds it (UPDATE IGNORE skips a duplicate key), so two records are never merged by accident.
 */
export async function addOrder(db: Db, id: string, order: Omit<NewCustomer, 'id' | 'venueId'>): Promise<void> {
  await db.query(
    `UPDATE customers SET
       orders_count = orders_count + 1,
       first_order_at = LEAST(first_order_at, ?),
       last_order_at = GREATEST(last_order_at, ?),
       name = COALESCE(?, name)
     WHERE id = ?`,
    [order.orderedAt, order.orderedAt, order.name, id],
  );
  await db.query('UPDATE IGNORE customers SET user_id = COALESCE(user_id, ?) WHERE id = ?', [order.userId, id]);
  await db.query(
    'UPDATE IGNORE customers SET phone_hash = COALESCE(phone_hash, ?), phone_last3 = COALESCE(phone_last3, ?) WHERE id = ?',
    [order.phoneHash, order.phoneLast3, id],
  );
  await db.query('UPDATE IGNORE customers SET email = COALESCE(email, ?) WHERE id = ?', [order.email, id]);
}

export async function addItems(
  db: Db,
  customerId: string,
  items: { variant_id: string; name: string; qty: number }[],
): Promise<void> {
  for (const item of items) {
    await db.query(
      `INSERT INTO customer_items (customer_id, variant_id, name, qty) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE qty = qty + VALUES(qty), name = VALUES(name)`,
      [customerId, item.variant_id, item.name.slice(0, 120), item.qty],
    );
  }
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export async function listCustomers(db: Db, filter: ListFilter): Promise<CustomerRow[]> {
  const where = ['venue_id = ?'];
  const params: unknown[] = [filter.venueId];
  if (filter.kind === 'account') where.push('user_id IS NOT NULL');
  if (filter.kind === 'guest') where.push('user_id IS NULL');
  if (filter.last3 !== undefined) {
    where.push('phone_last3 = ?');
    params.push(filter.last3);
  }
  if (filter.name !== undefined) {
    where.push('name LIKE ?');
    params.push(`%${escapeLike(filter.name)}%`);
  }
  if (filter.after) {
    where.push('(last_order_at < ? OR (last_order_at = ? AND id < ?))');
    params.push(filter.after.lastOrderAt, filter.after.lastOrderAt, filter.after.id);
  }
  params.push(filter.limit);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${COLUMNS} FROM customers WHERE ${where.join(' AND ')}
     ORDER BY last_order_at DESC, id DESC LIMIT ?`,
    params,
  );
  return rows.map(toCustomer);
}

export async function findCustomer(db: Db, venueId: string, id: string): Promise<CustomerRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(`SELECT ${COLUMNS} FROM customers WHERE venue_id = ? AND id = ?`, [
    venueId,
    id,
  ]);
  return rows[0] ? toCustomer(rows[0]) : null;
}

export async function usualItems(
  db: Db,
  customerId: string,
): Promise<{ variant_id: string; name: string; qty: number }[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT variant_id, name, qty FROM customer_items WHERE customer_id = ? ORDER BY qty DESC, name ASC LIMIT 5',
    [customerId],
  );
  return rows.map((row) => ({
    variant_id: String(row['variant_id']),
    name: String(row['name']),
    qty: Number(row['qty']),
  }));
}
