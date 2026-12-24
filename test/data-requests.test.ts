import { randomUUID } from 'node:crypto';
import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import {
  BAR_PRAZA_VENUE_ID,
  expectMatchesOpenApi,
  startMysql,
  startTestJwks,
  type MysqlHandle,
  type TestDatabase,
  type TestJwks,
} from '@barpraza/testing';
import { unzipSync, strFromU8 } from 'fflate';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createConsentsService } from '../src/application/consents.service.js';
import { createCustomersService } from '../src/application/customers.service.js';
import { createDataRequestsService } from '../src/application/data-requests.service.js';
import { createPreferencesService } from '../src/application/preferences.service.js';
import type {
  AccountProfile,
  CustomerOrder,
  ObjectStore,
  ServiceData,
  ServiceDataReader,
} from '../src/ports/clients.js';
import { withTransaction } from '@barpraza/service-kit';

const VENUE = BAR_PRAZA_VENUE_ID;
const ORIGIN = 'https://bp.localhost';
const ANA = '33333333-3333-4333-8333-333333333333';
const LUIS = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_ROW = '55555555-5555-4555-8555-555555555555';
const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

const order = (id: string, status: string): CustomerOrder => ({
  id,
  number: '#1',
  status,
  channel: 'app',
  customer_name: 'Ana Pérez',
  total_cents: 1250,
  placed_at: '2026-12-01T12:00:00.000Z',
  pickup_at: null,
  items: [{ name: 'Pulpo á feira', qty: 1, price_cents: 1250 }],
});

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;
let orders: Record<string, CustomerOrder[]>;
let profiles: Record<string, AccountProfile | null>;
let files: Map<string, Uint8Array>;
let clock: Date;
let ordersFail = false;
let servicesFail = false;
const KEPT: ServiceData = {
  payments: { saved_cards: [{ last4: '4242' }] },
  notify: { messages: [{ channel: 'email' }] },
  growth: { loyalty_cards: [{ stamps: 3 }] },
  booking: { waitlist: [] },
  channels: { conversations: [] },
};
const dataOf = vi.fn<ServiceDataReader['dataOf']>(() =>
  servicesFail ? Promise.reject(new Error('growth down')) : Promise.resolve(KEPT),
);

const store: ObjectStore = {
  put: (key, bytes) => Promise.resolve(void files.set(key, bytes)),
  get: (key) => Promise.resolve(files.get(key) ?? null),
  remove: (key) => Promise.resolve(void files.delete(key)),
};
const service = () =>
  createDataRequestsService({
    pool: db.pool,
    venueId: VENUE,
    orders: {
      ordersOf: (userId) =>
        ordersFail ? Promise.reject(new Error('ordering down')) : Promise.resolve(orders[userId] ?? []),
    },
    profiles: { profileOf: (userId) => Promise.resolve(profiles[userId] ?? null) },
    serviceData: { dataOf },
    store,
    publicUrl: ORIGIN,
    now: () => clock,
  });

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  app = buildApp({
    serviceName: 'bp-customers',
    pool: db.pool,
    logger: createLogger('silent'),
    broker,
    customers: createCustomersService({ pool: db.pool, venueId: VENUE, pepper: 'p'.repeat(32) }),
    dataRequests: service(),
    preferences: createPreferencesService({ pool: db.pool }),
    consents: createConsentsService({ pool: db.pool, policyVersion: '2026-12' }),
    auth: createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer }),
    csrf: { allowedOrigins: [ORIGIN], cookieName: 'bp_csrf' },
    venueId: VENUE,
  });
});
afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  for (const table of [
    'export_links',
    'erasure_replies',
    'data_requests',
    'consents',
    'customer_preferences',
    'customer_items',
    'customers',
    'outbox',
  ]) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  clock = new Date('2026-12-14T12:00:00.000Z');
  orders = { [ANA]: [order('order-1', 'collected')] };
  profiles = {
    [ANA]: { id: ANA, email: 'ana@example.com', display_name: 'Ana Pérez', phone: '+34986123456', locale: 'gl' },
  };
  files = new Map();
  ordersFail = false;
  servicesFail = false;
  await db.pool.query(
    `INSERT INTO customers (id, venue_id, user_id, name, phone_hash, phone_last3, email, first_order_at, last_order_at, orders_count)
     VALUES (?, ?, ?, 'Ana Pérez', ?, '456', 'ana@example.com', NOW(3), NOW(3), 1)`,
    [CUSTOMER_ROW, VENUE, ANA, 'h'.repeat(64)],
  );
  await db.pool.query("INSERT INTO customer_items (customer_id, variant_id, name, qty) VALUES (?, 'v-1', 'Pulpo', 2)", [
    CUSTOMER_ROW,
  ]);
  await db.pool.query(
    "INSERT INTO customer_preferences (venue_id, user_id, language, allergen_filter) VALUES (?, ?, 'gl', '[]')",
    [VENUE, ANA],
  );
  await db.pool.query(
    "INSERT INTO consents (id, venue_id, user_id, kind, granted, policy_version, source) VALUES (?, ?, ?, 'privacy', 1, '1', 'pwa')",
    [randomUUID(), VENUE, ANA],
  );
});

const customerCookie = async (sub: string) => `bp_customer=${await jwks.signCustomerToken({ sub })}; bp_csrf=t`;
const staffCookie = async (perms: string[]) =>
  `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms })}; bp_csrf=t`;
const withCsrf = <T extends request.Test>(call: T, csrf = true): T =>
  csrf ? (call.set('Origin', ORIGIN).set('X-CSRF-Token', 't') as T) : call;

async function events(type: string): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT payload FROM outbox WHERE type = ? ORDER BY occurred_at',
    [type],
  );
  return rows.map((row) => {
    const payload = typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload'];
    return (payload as { data: Record<string, unknown> }).data;
  });
}

async function count(table: string): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM ${table}`);
  return Number(rows[0]?.['total']);
}

const exportData = async (sub = ANA, csrf = true) =>
  withCsrf(
    request(app)
      .post('/api/v1/me/data-export')
      .set('Cookie', await customerCookie(sub)),
    csrf,
  );
const erasure = async (userId: string, scope = 'customers.erase') =>
  request(app)
    .post('/internal/erasure-requests')
    .set('Authorization', `Bearer ${await jwks.signServiceToken({ sub: 'identity', scope })}`)
    .send({ user_id: userId });
const list = async (query = '', perms = ['customers.privacy']) =>
  request(app)
    .get(`/api/v1/data-requests${query}`)
    .set('Cookie', await staffCookie(perms));
const patch = async (id: string, body: object, perms = ['customers.privacy'], csrf = true) =>
  withCsrf(
    request(app)
      .patch(`/api/v1/data-requests/${id}`)
      .set('Cookie', await staffCookie(perms)),
    csrf,
  ).send(body);

describe('POST /api/v1/me/data-export', () => {
  it('opens an access request due in 30 days, stores a zip of the data and mails a link through customer.export_ready', async () => {
    const res = await exportData();
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      kind: 'access',
      status: 'processing',
      customer_name: 'Ana Pérez',
      resolved_at: null,
    });
    expect(res.body.due_at).toBe('2027-01-13T12:00:00.000Z');
    expectMatchesOpenApi(res, 'customers', 'postMeDataExport');
    const [ready] = await events('customer.export_ready');
    expect(ready).toMatchObject({
      customer_id: ANA,
      email: 'ana@example.com',
      locale: 'gl',
      expires_at: '2026-12-21T12:00:00.000Z',
    });
    expect(String(ready?.['export_url'])).toMatch(
      /^https:\/\/bp\.localhost\/api\/v1\/data-exports\/[A-Za-z0-9_-]{43}$/,
    );
    const [key] = [...files.keys()];
    const unzipped = unzipSync(files.get(key as string) as Uint8Array);
    expect(Object.keys(unzipped).sort()).toEqual([
      'avisos.json',
      'consentimientos.json',
      'fidelidad.json',
      'habituales.json',
      'lista-de-espera.json',
      'pagos.json',
      'pedidos.json',
      'perfil.json',
      'preferencias.json',
      'whatsapp.json',
    ]);
    const read = (name: string): unknown => JSON.parse(strFromU8(unzipped[name] as Uint8Array));
    expect(dataOf).toHaveBeenLastCalledWith(ANA, ['order-1']);
    expect(['pagos', 'avisos', 'fidelidad', 'lista-de-espera', 'whatsapp'].map((name) => read(`${name}.json`))).toEqual(
      [KEPT.payments, KEPT.notify, KEPT.growth, KEPT.booking, KEPT.channels],
    );
    expect(JSON.parse(strFromU8(unzipped['perfil.json'] as Uint8Array))).toMatchObject({
      email: 'ana@example.com',
      phone: '+34986123456',
    });
    expect(JSON.parse(strFromU8(unzipped['pedidos.json'] as Uint8Array))).toHaveLength(1);
    expect(JSON.parse(strFromU8(unzipped['habituales.json'] as Uint8Array))).toEqual([
      { variant_id: 'v-1', name: 'Pulpo', qty: 2 },
    ]);
    expect(JSON.parse(strFromU8(unzipped['preferencias.json'] as Uint8Array))).toMatchObject({ language: 'gl' });
    expect(JSON.parse(strFromU8(unzipped['consentimientos.json'] as Uint8Array))).toHaveLength(1);
  });

  it('exports an account that never ordered, with empty orders and usual items', async () => {
    profiles[LUIS] = { id: LUIS, email: 'luis@example.com', display_name: 'Luis', phone: null, locale: 'es' };
    expect((await exportData(LUIS)).status).toBe(202);
    const unzipped = unzipSync([...files.values()][0] as Uint8Array);
    expect(JSON.parse(strFromU8(unzipped['habituales.json'] as Uint8Array))).toEqual([]);
    expect(JSON.parse(strFromU8(unzipped['pedidos.json'] as Uint8Array))).toEqual([]);
  });

  it('opens no request and stores no file when a service does not answer', async () => {
    servicesFail = true;
    expect((await exportData()).status).toBe(500);
    expect(files.size).toBe(0);
    expect(await count('data_requests')).toBe(0);
  });

  it('answers 409 request_open while an export is on its way and keeps no second file', async () => {
    await exportData();
    const second = await exportData();
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('request_open');
    expectMatchesOpenApi(second, 'customers', 'postMeDataExport');
    expect(files.size).toBe(1);
    expect(await count('data_requests')).toBe(1);
  });

  it('answers 401 for an account identity does not know, 403 without the CSRF pair and 401 for a staff token or no session', async () => {
    expect((await exportData(LUIS)).status).toBe(401);
    expect((await exportData(ANA, false)).status).toBe(403);
    expect(
      (
        await withCsrf(
          request(app)
            .post('/api/v1/me/data-export')
            .set('Cookie', await staffCookie(['customers.privacy'])),
        )
      ).status,
    ).toBe(401);
    expect((await withCsrf(request(app).post('/api/v1/me/data-export'))).status).toBe(401);
  });
});

describe('GET /api/v1/data-exports/{token}', () => {
  async function link(): Promise<string> {
    await exportData();
    const [ready] = await events('customer.export_ready');
    return String(ready?.['export_url']).split('/').at(-1) as string;
  }

  it('gives the zip once, closes the request and removes the file', async () => {
    const token = await link();
    const res = await request(app)
      .get(`/api/v1/data-exports/${token}`)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (chunk: Buffer) => chunks.push(chunk));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(Object.keys(unzipSync(new Uint8Array(res.body as Buffer))).length).toBe(10);
    expect(files.size).toBe(0);
    const again = await request(app).get(`/api/v1/data-exports/${token}`);
    expect(again.status).toBe(404);
    expectMatchesOpenApi(again, 'customers', 'getDataExportsByToken');
    expect((await list('?status=done')).body.requests).toHaveLength(1);
  });

  it('answers 404 for an unknown token, a token of the wrong shape and an expired link', async () => {
    const token = await link();
    expect((await request(app).get(`/api/v1/data-exports/${'a'.repeat(43)}`)).status).toBe(404);
    expect((await request(app).get('/api/v1/data-exports/short')).status).toBe(404);
    clock = new Date('2026-12-21T12:00:01.000Z');
    expect((await request(app).get(`/api/v1/data-exports/${token}`)).status).toBe(404);
  });

  it('answers 404 when the file is gone from the store', async () => {
    const token = await link();
    files.clear();
    expect((await request(app).get(`/api/v1/data-exports/${token}`)).status).toBe(404);
  });
});

describe('POST /internal/erasure-requests', () => {
  it('erases the data customers holds and asks the other services, with the orders of the customer', async () => {
    orders[ANA] = [order('order-1', 'collected'), order('order-2', 'cancelled')];
    const res = await erasure(ANA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'erasure', status: 'processing', resolved_at: null });
    expect(res.body.due_at).toBe('2027-01-13T12:00:00.000Z');
    expectMatchesOpenApi(res, 'customers', 'postInternalErasureRequests');
    expect(await events('customer.erasure_requested')).toEqual([
      {
        customer_id: ANA,
        request_id: res.body.id,
        due_at: '2027-01-13T12:00:00.000Z',
        order_ids: ['order-1', 'order-2'],
      },
    ]);
    const [rows] = await db.pool.query<RowDataPacket[]>(
      'SELECT name, phone_hash, phone_last3, email, user_id, orders_count FROM customers',
    );
    expect(rows).toEqual([
      { name: null, phone_hash: null, phone_last3: null, email: null, user_id: null, orders_count: 1 },
    ]);
    expect(await count('customer_items')).toBe(0);
    expect(await count('customer_preferences')).toBe(0);
    expect(await count('consents')).toBe(0);
    const [named] = await db.pool.query<RowDataPacket[]>('SELECT customer_name FROM data_requests');
    expect(named).toEqual([{ customer_name: null }]);
  });

  it('waits while an order is open, then starts when the orders ended', async () => {
    orders[ANA] = [order('order-1', 'preparing')];
    const res = await erasure(ANA);
    expect(res.body.status).toBe('waiting');
    expect(await events('customer.erasure_requested')).toEqual([]);
    expect(await count('customer_preferences')).toBe(1);
    await service().sweep();
    expect(await events('customer.erasure_requested')).toEqual([]);
    orders[ANA] = [order('order-1', 'collected')];
    await service().sweep();
    expect(await events('customer.erasure_requested')).toHaveLength(1);
    expect((await list('?status=processing')).body.requests).toHaveLength(1);
    expect(await count('customer_preferences')).toBe(0);
    await service().sweep();
    expect(await events('customer.erasure_requested')).toHaveLength(1);
  });

  it('opens the erasure of an account that never ordered or has no name', async () => {
    const [guest] = await Promise.all([erasure(LUIS)]);
    expect(guest.body).toMatchObject({ status: 'processing', customer_name: null });
    const nameless = '66666666-6666-4666-8666-666666666666';
    await db.pool.query(
      'INSERT INTO customers (id, venue_id, user_id, first_order_at, last_order_at, orders_count) VALUES (?, ?, ?, NOW(3), NOW(3), 1)',
      [randomUUID(), VENUE, nameless],
    );
    expect((await erasure(nameless)).body.customer_name).toBeNull();
  });

  it('starts a waiting erasure once when two sweeps run together', async () => {
    orders[ANA] = [order('order-1', 'ready')];
    await erasure(ANA);
    orders[ANA] = [order('order-1', 'collected')];
    await Promise.all([service().sweep(), service().sweep()]);
    expect(await events('customer.erasure_requested')).toHaveLength(1);
  });

  it('answers the request already open for the account', async () => {
    const first = await erasure(ANA);
    const second = await erasure(ANA);
    expect(second.body.id).toBe(first.body.id);
    expect(await count('data_requests')).toBe(1);
  });

  it('refuses a bad body, a token without customers.erase and a staff cookie', async () => {
    expect(
      (
        await request(app)
          .post('/internal/erasure-requests')
          .set('Authorization', `Bearer ${await jwks.signServiceToken({ sub: 'identity', scope: 'customers.erase' })}`)
          .send({})
      ).status,
    ).toBe(400);
    expect((await erasure(ANA, 'orders.history')).status).toBe(403);
    expect(
      (
        await request(app)
          .post('/internal/erasure-requests')
          .set('Cookie', await staffCookie(['customers.privacy']))
          .send({ user_id: ANA })
      ).status,
    ).toBe(401);
    expect(await events('customer.erasure_requested')).toEqual([]);
  });

  it('opens nothing when ordering does not answer', async () => {
    ordersFail = true;
    expect((await erasure(ANA)).status).toBe(500);
    expect(await count('data_requests')).toBe(0);
    expect(await count('customer_preferences')).toBe(1);
  });
});

describe('the answers of the services', () => {
  const reply = (requestId: string, name: string) =>
    withTransaction(db.pool, (tx) => service().recordReply(tx, requestId, name));

  it('closes the erasure when every service has answered, once', async () => {
    const id = (await erasure(ANA)).body.id as string;
    for (const name of ['ordering', 'notify', 'growth', 'booking', 'channels']) await reply(id, name);
    expect((await list('?status=processing')).body.requests).toHaveLength(1);
    await reply(id, 'ordering');
    await reply(id, 'payments');
    const done = (await list('?status=done')).body.requests as { id: string; resolved_at: string | null }[];
    expect(done.map((item) => item.id)).toEqual([id]);
    expect(done[0]?.resolved_at).not.toBeNull();
    expect(await events('audit.entry')).toEqual(
      expect.arrayContaining([expect.objectContaining({ action: 'customers.erasure_done' })]),
    );
    await reply(id, 'payments');
    expect(await count('erasure_replies')).toBe(6);
  });

  it('ignores an answer for an unknown request or for an access request', async () => {
    await reply(randomUUID(), 'ordering');
    await exportData();
    const [access] = (await list('')).body.requests as { id: string }[];
    await reply(access?.id as string, 'ordering');
    expect(await count('erasure_replies')).toBe(0);
  });
});

describe('GET /api/v1/data-requests', () => {
  it('lists the requests newest first with the customer by name only', async () => {
    await exportData();
    clock = new Date('2026-12-14T13:00:00.000Z');
    const erased = await erasure(ANA);
    const res = await list();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'customers', 'getDataRequests');
    expect((res.body.requests as { kind: string }[]).map((item) => item.kind).sort()).toEqual(['access', 'erasure']);
    expect(JSON.stringify(res.body)).not.toContain('ana@example.com');
    expect(JSON.stringify(res.body)).not.toContain(ANA);
    expect(res.body.requests.find((item: { id: string }) => item.id === erased.body.id).customer_name).toBeNull();
  });

  it('filters by status and refuses an unknown status', async () => {
    await exportData();
    expect((await list('?status=processing')).body.requests).toHaveLength(1);
    expect((await list('?status=waiting')).body.requests).toEqual([]);
    const bad = await list('?status=nope');
    expect(bad.status).toBe(400);
    expectMatchesOpenApi(bad, 'customers', 'getDataRequests');
  });

  it('is for customers.privacy only and never for a customer', async () => {
    expect((await list('', ['customers.view'])).status).toBe(403);
    expect((await request(app).get('/api/v1/data-requests')).status).toBe(401);
    expect(
      (
        await request(app)
          .get('/api/v1/data-requests')
          .set('Cookie', await customerCookie(ANA))
      ).status,
    ).toBe(401);
  });
});

describe('PATCH /api/v1/data-requests/{id}', () => {
  async function accessRequest(): Promise<string> {
    return ((await exportData()).body as { id: string }).id;
  }

  it('closes an access request as done with a note and audits it', async () => {
    const id = await accessRequest();
    const res = await patch(id, { status: 'done', note: 'Entregado por teléfono' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: 'done', note: 'Entregado por teléfono' });
    expect(res.body.resolved_at).not.toBeNull();
    expectMatchesOpenApi(res, 'customers', 'patchDataRequestsById');
    expect(await events('audit.entry')).toEqual([
      expect.objectContaining({
        action: 'customers.data_request_resolved',
        entity: 'data_request',
        entity_id: id,
        data: { kind: 'access', from: 'processing', to: 'done' },
      }),
    ]);
  });

  it('rejects an erasure that waits for an order', async () => {
    orders[ANA] = [order('order-1', 'ready')];
    const id = ((await erasure(ANA)).body as { id: string }).id;
    expect((await patch(id, { status: 'rejected', note: 'Pedido abierto' })).body).toMatchObject({
      status: 'rejected',
    });
    expect(await events('customer.erasure_requested')).toEqual([]);
  });

  it('refuses to close an erasure as done, an erasure that started and a request that is closed', async () => {
    orders[ANA] = [order('order-1', 'ready')];
    const waiting = ((await erasure(ANA)).body as { id: string }).id;
    const early = await patch(waiting, { status: 'done' });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('invalid_state');
    expectMatchesOpenApi(early, 'customers', 'patchDataRequestsById');
    await db.pool.query("UPDATE data_requests SET status = 'processing' WHERE id = ?", [waiting]);
    expect((await patch(waiting, { status: 'rejected' })).status).toBe(409);
    const access = await accessRequest();
    await patch(access, { status: 'rejected' });
    expect((await patch(access, { status: 'done' })).status).toBe(409);
  });

  it.each([
    ['an unknown status', { status: 'pending' }],
    ['no status', {}],
    ['a note that is too long', { status: 'done', note: 'x'.repeat(301) }],
    ['an extra field', { status: 'done', user_id: 'x' }],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const id = await accessRequest();
    const res = await patch(id, body);
    expect(res.status).toBe(400);
    expectMatchesOpenApi(res, 'customers', 'patchDataRequestsById');
  });

  it('answers 404 for an unknown request, 403 without customers.privacy and 403 without the CSRF pair', async () => {
    const id = await accessRequest();
    const missing = await patch(randomUUID(), { status: 'done' });
    expect(missing.status).toBe(404);
    expectMatchesOpenApi(missing, 'customers', 'patchDataRequestsById');
    expect((await patch(id, { status: 'done' }, ['customers.view'])).status).toBe(403);
    expect((await patch(id, { status: 'done' }, ['customers.privacy'], false)).status).toBe(403);
  });
});

describe('the sweep of export links', () => {
  it('closes the request and removes the file of a link that expired unused', async () => {
    await exportData();
    await service().sweep();
    expect(files.size).toBe(1);
    clock = new Date('2026-12-21T12:00:01.000Z');
    await service().sweep();
    expect(files.size).toBe(0);
    expect((await list('?status=done')).body.requests[0].note).toBe('link_expired');
  });
});
