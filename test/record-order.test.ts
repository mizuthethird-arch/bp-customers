import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { orderCreated, testService } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;

const USER = '33333333-3333-4333-8333-333333333333';

async function record(data: Record<string, unknown> = {}, occurredAt?: string): Promise<void> {
  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    await testService(db.pool).recordOrder(conn, orderCreated(data, occurredAt));
    await conn.commit();
  } finally {
    conn.release();
  }
}

async function customers(): Promise<RowDataPacket[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM customers ORDER BY first_order_at');
  return rows;
}

async function createdEvents(): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'customer.created'");
  return rows.map((row) => row['payload'] as Record<string, unknown>);
}

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
});

beforeEach(async () => {
  for (const table of ['customer_items', 'customers', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
});

afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

describe('recordOrder', () => {
  it('creates a guest with a hashed phone, its last three digits and customer.created', async () => {
    await record({ customer_phone: '+34 600 111 222', customer_email: 'Ana@Example.test' });
    const [row] = await customers();
    expect(row).toMatchObject({
      name: 'Ana',
      user_id: null,
      phone_last3: '222',
      email: 'ana@example.test',
      orders_count: 1,
    });
    expect(String(row?.['phone_hash'])).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain('600111222');
    const events = await createdEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.['data']).toEqual({ customer_id: row?.['id'], venue_id: row?.['venue_id'], has_account: false });
  });

  it('recognises the same phone written another way and publishes nothing new', async () => {
    await record({ customer_phone: '600 111 222' }, '2026-12-01T12:00:00.000Z');
    await record({ customer_phone: '+34600111222', customer_name: 'Ana P.' }, '2026-12-05T12:00:00.000Z');
    const rows = await customers();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Ana P.', orders_count: 2 });
    expect((rows[0]?.['first_order_at'] as Date).toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect((rows[0]?.['last_order_at'] as Date).toISOString()).toBe('2026-12-05T12:00:00.000Z');
    expect(await createdEvents()).toHaveLength(1);
  });

  it('keeps the latest order time when an older order arrives late', async () => {
    await record({ customer_phone: '600111222' }, '2026-12-05T12:00:00.000Z');
    await record({ customer_phone: '600111222' }, '2026-12-01T12:00:00.000Z');
    const [row] = await customers();
    expect((row?.['first_order_at'] as Date).toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect((row?.['last_order_at'] as Date).toISOString()).toBe('2026-12-05T12:00:00.000Z');
  });

  it('recognises an account holder by user id and links an earlier guest with the same phone', async () => {
    await record({ customer_phone: '600111222' });
    await record({ customer_phone: '600111222', customer_id: USER });
    await record({ customer_id: USER });
    const rows = await customers();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: USER, orders_count: 3 });
  });

  it('marks has_account on customer.created for a first order from an account', async () => {
    await record({ customer_id: USER });
    expect((await createdEvents())[0]?.['data']).toMatchObject({ has_account: true });
  });

  it('never merges two customers when an order carries keys of both', async () => {
    await record({ customer_email: 'ana@example.test' });
    await record({ customer_phone: '600111222' });
    await record({ customer_phone: '600111222', customer_email: 'ana@example.test' });
    const rows = await customers();
    expect(rows).toHaveLength(2);
    const byPhone = rows.find((row) => row['phone_last3'] === '222');
    expect(byPhone).toMatchObject({ orders_count: 2, email: null });
  });

  it('recognises a guest without phone by email', async () => {
    await record({ customer_email: 'ana@example.test' });
    await record({ customer_email: 'ANA@example.test' });
    expect(await customers()).toHaveLength(1);
  });

  it('creates one new customer per order for a guest with no phone and no email', async () => {
    await record();
    await record();
    expect(await customers()).toHaveLength(2);
  });

  it('adds the units of each item to the customer projection', async () => {
    await record({
      customer_phone: '600111222',
      items: [
        { variant_id: 'v-pulpo', name: 'Pulpo á feira', qty: 2 },
        { variant_id: 'v-tortilla', name: 'Tortilla', qty: 1 },
      ],
    });
    await record({
      customer_phone: '600111222',
      items: [{ variant_id: 'v-pulpo', name: 'Pulpo á feira (ración)', qty: 1 }],
    });
    const [rows] = await db.pool.query<RowDataPacket[]>(
      'SELECT variant_id, name, qty FROM customer_items ORDER BY qty DESC',
    );
    expect(rows).toEqual([
      { variant_id: 'v-pulpo', name: 'Pulpo á feira (ración)', qty: 3 },
      { variant_id: 'v-tortilla', name: 'Tortilla', qty: 1 },
    ]);
  });

  it('accepts an order.created from before the customer fields existed', async () => {
    const old: Record<string, unknown> = { ...orderCreated().data };
    delete old['customer_name'];
    delete old['customer_phone'];
    delete old['items'];
    const conn = await db.pool.getConnection();
    try {
      await testService(db.pool).recordOrder(conn, { ...orderCreated(), data: old });
    } finally {
      conn.release();
    }
    expect(await customers()).toHaveLength(1);
    expect((await customers())[0]).toMatchObject({ name: null, orders_count: 1 });
  });

  it('ignores an event of another venue', async () => {
    const conn = await db.pool.getConnection();
    try {
      await testService(db.pool).recordOrder(conn, { ...orderCreated(), venue_id: 'other-venue' });
    } finally {
      conn.release();
    }
    expect(await customers()).toHaveLength(0);
  });
});
