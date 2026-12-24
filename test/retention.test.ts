import { randomUUID } from 'node:crypto';
import { BAR_PRAZA_VENUE_ID, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { forgetOldGuests } from '../src/application/retention.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const LIMIT = '2025-12-24T12:00:00.000Z';
const JUST_OVER = '2025-12-24T11:59:59.999Z';
const VERY_OLD = '2015-01-01T12:00:00.000Z';

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  for (const table of ['customer_items', 'customers']) await db.pool.query(`DELETE FROM ${table}`);
});

async function customer(lastOrderAt: string, userId: string | null = null): Promise<string> {
  const id = randomUUID();
  await db.pool.query(
    `INSERT INTO customers (id, venue_id, user_id, name, first_order_at, last_order_at, orders_count)
     VALUES (?, ?, ?, 'Ana', ?, ?, 2)`,
    [id, BAR_PRAZA_VENUE_ID, userId, new Date(VERY_OLD), new Date(lastOrderAt)],
  );
  await db.pool.query(
    "INSERT INTO customer_items (customer_id, variant_id, name, qty) VALUES (?, 'v-1', 'Pulpo', 2), (?, 'v-2', 'Pan', 1)",
    [id, id],
  );
  return id;
}

async function idsIn(table: 'customers' | 'customer_items'): Promise<string[]> {
  const column = table === 'customers' ? 'id' : 'customer_id';
  const [rows] = await db.pool.query<RowDataPacket[]>(`SELECT DISTINCT ${column} AS id FROM ${table}`);
  return rows.map((row) => String(row['id'])).sort();
}

async function expectKept(...ids: string[]): Promise<void> {
  expect(await idsIn('customers')).toEqual([...ids].sort());
  expect(await idsIn('customer_items')).toEqual([...ids].sort());
}

describe('forgetOldGuests', () => {
  it('deletes a guest and their items just after the limit, not at the limit', async () => {
    await customer(JUST_OVER);
    const atLimit = await customer(LIMIT);
    expect(await forgetOldGuests(db.pool, 12, NOW)).toEqual({ guests: 1 });
    await expectKept(atLimit);
  });

  it('keeps a guest with a newer order, however old the first one is', async () => {
    const recent = await customer('2026-12-23T12:00:00.000Z');
    expect(await forgetOldGuests(db.pool, 12, NOW)).toEqual({ guests: 0 });
    await expectKept(recent);
  });

  it('keeps every customer with an account, however old', async () => {
    const accounts = [await customer(JUST_OVER, randomUUID()), await customer(VERY_OLD, randomUUID())];
    await customer(VERY_OLD);
    expect(await forgetOldGuests(db.pool, 12, NOW)).toEqual({ guests: 1 });
    await expectKept(...accounts);
  });

  it('uses the months it is given', async () => {
    await customer('2026-11-24T11:59:59.999Z');
    const atLimit = await customer('2026-11-24T12:00:00.000Z');
    expect(await forgetOldGuests(db.pool, 1, NOW)).toEqual({ guests: 1 });
    await expectKept(atLimit);
  });

  it('changes nothing the second time', async () => {
    await customer(JUST_OVER);
    await customer(VERY_OLD);
    expect(await forgetOldGuests(db.pool, 12, NOW)).toEqual({ guests: 2 });
    expect(await forgetOldGuests(db.pool, 12, NOW)).toEqual({ guests: 0 });
  });

  it('uses the time of the call by default', async () => {
    const recent = await customer(new Date().toISOString());
    await customer(VERY_OLD);
    expect(await forgetOldGuests(db.pool, 12)).toEqual({ guests: 1 });
    await expectKept(recent);
  });
});
