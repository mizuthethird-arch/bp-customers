import {
  BAR_PRAZA_VENUE_ID,
  expectMatchesOpenApi,
  startMysql,
  type MysqlHandle,
  type TestDatabase,
} from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '@barpraza/service-kit';
import { buildApp } from '../src/app.js';
import { createConsentsService } from '../src/application/consents.service.js';
import { createPreferencesService } from '../src/application/preferences.service.js';
import {
  asStaff,
  broker,
  noRequests,
  orderCreated,
  startIdentity,
  testApp,
  testService,
  type Identity,
} from './helpers.js';

const LIST = '/api/v1/customers';
const USER = '33333333-3333-4333-8333-333333333333';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let viewer: string;
let floor: string;

const app = () => testApp(identity, db.pool);
const get = (path: string, token = viewer) => asStaff(app(), path, token);

async function record(data: Record<string, unknown>, occurredAt: string): Promise<void> {
  const conn = await db.pool.getConnection();
  try {
    await testService(db.pool).recordOrder(conn, orderCreated(data, occurredAt));
  } finally {
    conn.release();
  }
}

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  viewer = await identity.sign(['customers.view']);
  floor = await identity.sign(['orders.view']);
  await record(
    { customer_name: 'Ana Pérez', customer_phone: '600111222', customer_email: 'ana@example.test' },
    '2026-12-01T12:00:00.000Z',
  );
  await record(
    {
      customer_name: 'Ana Pérez',
      customer_phone: '600111222',
      items: [
        { variant_id: 'v-pulpo', name: 'Pulpo á feira', qty: 2 },
        { variant_id: 'v-tortilla', name: 'Tortilla', qty: 1 },
      ],
    },
    '2026-12-03T12:00:00.000Z',
  );
  await record(
    { customer_name: 'Brais Otero', customer_id: USER, customer_phone: '611000333' },
    '2026-12-02T12:00:00.000Z',
  );
  await record({ customer_name: '50%_off', customer_email: 'x@y.es' }, '2026-11-30T12:00:00.000Z');
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

describe('GET /api/v1/customers', () => {
  it('lists customers newest order first with masked contact data only', async () => {
    const res = await get(LIST);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'customers', 'getCustomers');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.items.map((c: { name: string }) => c.name)).toEqual(['Ana Pérez', 'Brais Otero', '50%_off']);
    expect(res.body.items[0]).toMatchObject({
      kind: 'guest',
      phone_masked: '··· ··· 222',
      email_masked: 'a···@example.test',
      orders_count: 2,
      last_order_at: '2026-12-03T12:00:00.000Z',
    });
    expect(res.body.items[1]).toMatchObject({ kind: 'account', email_masked: null });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/600111222|611000333|ana@example\.test|phone_hash/);
    expect(res.body.next_cursor).toBeNull();
  });

  it('filters by kind', async () => {
    const accounts = await get(`${LIST}?kind=account`);
    expect(accounts.body.items.map((c: { name: string }) => c.name)).toEqual(['Brais Otero']);
    const guests = await get(`${LIST}?kind=guest`);
    expect(guests.body.items).toHaveLength(2);
  });

  it('searches by part of the name, ignoring case, and by the last three digits', async () => {
    expect((await get(`${LIST}?q=ana`)).body.items.map((c: { name: string }) => c.name)).toEqual(['Ana Pérez']);
    expect((await get(`${LIST}?q=333`)).body.items.map((c: { name: string }) => c.name)).toEqual(['Brais Otero']);
  });

  it('treats % and _ in the search as plain text', async () => {
    expect((await get(`${LIST}?q=${encodeURIComponent('%')}`)).body.items.map((c: { name: string }) => c.name)).toEqual(
      ['50%_off'],
    );
    expect((await get(`${LIST}?q=_`)).body.items).toHaveLength(1);
  });

  it('pages with a cursor', async () => {
    const service = testService(db.pool);
    const first = await service.list({ limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.next_cursor).not.toBeNull();
    const res = await get(`${LIST}?cursor=${encodeURIComponent(String(first.next_cursor))}`);
    expect(res.status).toBe(200);
    expect(res.body.items.map((c: { name: string }) => c.name)).toEqual(['Brais Otero', '50%_off']);
  });

  it.each([['kind=vip'], ['q='], [`q=${'a'.repeat(81)}`], ['cursor=not-a-cursor']])(
    'answers 400 validation_error to %s',
    async (query) => {
      const res = await get(`${LIST}?${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
    },
  );

  it('answers 401 without a session and 403 without customers.view', async () => {
    expect((await request(app()).get(LIST)).status).toBe(401);
    expect((await get(LIST, floor)).status).toBe(403);
  });

  it('shows nothing of another venue', async () => {
    const other = await identity.sign(['customers.view'], '99999999-9999-4999-8999-999999999999');
    const res = await get(LIST, other);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });
});

describe('GET /api/v1/customers/{id}', () => {
  it('answers the detail with its usual items and no full contact data', async () => {
    const list = await get(`${LIST}?q=ana`);
    const res = await get(`${LIST}/${String(list.body.items[0].id)}`);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'customers', 'getCustomersById');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      name: 'Ana Pérez',
      orders_count: 2,
      first_order_at: '2026-12-01T12:00:00.000Z',
      usual_items: [
        { variant_id: 'v-pulpo', name: 'Pulpo á feira', qty: 3 },
        { variant_id: 'v-tortilla', name: 'Tortilla', qty: 1 },
      ],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/600111222|ana@example\.test/);
  });

  it('answers 404 to an unknown id and to a customer of another venue', async () => {
    expect((await get(`${LIST}/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
    const list = await get(LIST);
    const other = await identity.sign(['customers.view'], '99999999-9999-4999-8999-999999999999');
    expect((await get(`${LIST}/${String(list.body.items[0].id)}`, other)).status).toBe(404);
  });

  it('answers 403 without customers.view', async () => {
    expect((await get(`${LIST}/x`, floor)).status).toBe(403);
  });
});

describe('health and failures', () => {
  it('answers /readyz when MySQL and the broker are reachable', async () => {
    expect((await request(app()).get('/readyz')).status).toBe(200);
  });

  it('answers 500 when the list fails for a reason other than the cursor', async () => {
    const service = { ...testService(db.pool), list: () => Promise.reject(new Error('db down')) };
    const broken = buildApp({
      serviceName: 'bp-customers',
      pool: db.pool,
      logger: createLogger('silent'),
      broker,
      customers: service,
      dataRequests: { ...noRequests },
      preferences: createPreferencesService({ pool: db.pool }),
      consents: createConsentsService({ pool: db.pool, policyVersion: '2026-12' }),
      venueId: BAR_PRAZA_VENUE_ID,
      csrf: { allowedOrigins: [], cookieName: 'bp_csrf' },
      auth: identity.auth,
    });
    expect((await asStaff(broken, LIST, viewer)).status).toBe(500);
  });

  it('lists a guest who left no name', async () => {
    await record(
      { customer_name: null, customer_phone: null, customer_email: 'noname@example.test' },
      '2026-11-01T12:00:00.000Z',
    );
    const res = await get(`${LIST}?kind=guest`);
    expect(res.body.items.some((c: { name: string | null }) => c.name === null)).toBe(true);
  });
});
