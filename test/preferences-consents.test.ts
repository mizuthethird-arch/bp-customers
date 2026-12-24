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
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createConsentsService, type ConsentInput } from '../src/application/consents.service.js';
import { createCustomersService } from '../src/application/customers.service.js';
import { createPreferencesService } from '../src/application/preferences.service.js';

const ORIGIN = 'https://bp.localhost';
const ANA = '33333333-3333-4333-8333-333333333333';
const LUIS = '44444444-4444-4444-8444-444444444444';
const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  app = buildApp({
    serviceName: 'bp-customers',
    pool: db.pool,
    logger: createLogger('silent'),
    broker,
    customers: createCustomersService({ pool: db.pool, venueId: BAR_PRAZA_VENUE_ID, pepper: 'p'.repeat(32) }),
    preferences: createPreferencesService({ pool: db.pool }),
    consents: createConsentsService({ pool: db.pool, policyVersion: '2026-12' }),
    auth: createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer }),
    csrf: { allowedOrigins: [ORIGIN], cookieName: 'bp_csrf' },
    venueId: BAR_PRAZA_VENUE_ID,
  });
});

afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});

beforeEach(async () => {
  for (const table of ['consents', 'customer_preferences', 'customers', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
});

const customerCookie = async (sub: string) => `bp_customer=${await jwks.signCustomerToken({ sub })}; bp_csrf=t`;

async function send(method: 'get' | 'patch' | 'post', path: string, cookie: string | null, body?: object, csrf = true) {
  let call = request(app)[method](`/api/v1${path}`);
  if (cookie !== null) call = call.set('Cookie', cookie);
  if (csrf) call = call.set('Origin', ORIGIN).set('X-CSRF-Token', 't');
  return body === undefined ? call : call.send(body);
}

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

const consent = (kind: string, granted: boolean, extra: object = {}) => ({
  kind,
  granted,
  policy_version: '2026-12',
  source: 'pwa',
  ...extra,
});

describe('GET and PATCH /api/v1/me/preferences', () => {
  it('answers the defaults to a customer who never saved any', async () => {
    const res = await send('get', '/me/preferences', await customerCookie(ANA));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      notify_ready: true,
      preferred_payment: 'at_pickup',
      language: 'es',
      allergen_filter: [],
    });
    expectMatchesOpenApi(res, 'customers', 'getMePreferences');
  });

  it('changes only the fields sent and keeps them', async () => {
    const cookie = await customerCookie(ANA);
    const first = await send('patch', '/me/preferences', cookie, {
      language: 'gl',
      allergen_filter: ['gluten', 'molluscs'],
    });
    expect(first.status).toBe(200);
    expectMatchesOpenApi(first, 'customers', 'patchMePreferences');
    const second = await send('patch', '/me/preferences', cookie, { notify_ready: false });
    expect(second.body).toEqual({
      notify_ready: false,
      preferred_payment: 'at_pickup',
      language: 'gl',
      allergen_filter: ['gluten', 'molluscs'],
    });
    expect((await send('get', '/me/preferences', cookie)).body).toEqual(second.body);
  });

  it('keeps the preferences of each customer apart', async () => {
    await send('patch', '/me/preferences', await customerCookie(ANA), { language: 'gl' });
    const other = await send('get', '/me/preferences', await customerCookie(LUIS));
    expect(other.body.language).toBe('es');
  });

  it.each([
    ['an unknown field', { theme: 'dark' }],
    ['no field', {}],
    ['a language that is not es or gl', { language: 'en' }],
    ['an unknown allergen', { allergen_filter: ['gluten', 'pizza'] }],
    ['the same allergen twice', { allergen_filter: ['gluten', 'gluten'] }],
    ['a payment that is not offered', { preferred_payment: 'cash' }],
    ['a notify flag that is not a boolean', { notify_ready: 'yes' }],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const res = await send('patch', '/me/preferences', await customerCookie(ANA), body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'customers', 'patchMePreferences');
  });

  it('refuses a write without the CSRF pair, a staff token and no session', async () => {
    expect((await send('patch', '/me/preferences', await customerCookie(ANA), { language: 'gl' }, false)).status).toBe(
      403,
    );
    const staff = `bp_customer=${await jwks.signStaffToken({ role: 'owner', perms: ['customers.view'] })}; bp_csrf=t`;
    expect((await send('get', '/me/preferences', staff)).status).toBe(401);
    expect((await send('patch', '/me/preferences', staff, { language: 'gl' })).status).toBe(401);
    expect((await send('get', '/me/preferences', null)).status).toBe(401);
  });
});

describe('POST and GET /api/v1/me/consents', () => {
  it('writes a dated record and publishes consent.changed with the id of the account, before its first order', async () => {
    const res = await send('post', '/me/consents', await customerCookie(ANA), consent('marketing', true));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: 'marketing', granted: true, policy_version: '2026-12', source: 'pwa' });
    expect(new Date(res.body.created_at).getTime()).toBeGreaterThan(0);
    expectMatchesOpenApi(res, 'customers', 'postMeConsents');
    expect(await events('consent.changed')).toEqual([{ customer_id: ANA, kind: 'marketing', granted: true }]);
  });

  it('stores the policy version the service publishes, not the one the browser sends', async () => {
    const res = await send(
      'post',
      '/me/consents',
      await customerCookie(ANA),
      consent('privacy', true, { policy_version: '2020-01' }),
    );
    expect(res.status).toBe(201);
    expect(res.body.policy_version).toBe('2026-12');
  });

  it('keeps the id of the account, the one the orders carry, after it has ordered', async () => {
    await db.pool.query(
      `INSERT INTO customers (id, venue_id, user_id, first_order_at, last_order_at, orders_count) VALUES (?, ?, ?, NOW(3), NOW(3), 1)`,
      ['55555555-5555-4555-8555-555555555555', BAR_PRAZA_VENUE_ID, ANA],
    );
    await send('post', '/me/consents', await customerCookie(ANA), consent('push', true));
    expect(await events('consent.changed')).toEqual([{ customer_id: ANA, kind: 'push', granted: true }]);
  });

  it('never edits a record: a change adds one and the list shows the latest of each kind', async () => {
    const cookie = await customerCookie(ANA);
    await send('post', '/me/consents', cookie, consent('privacy', true));
    await send('post', '/me/consents', cookie, consent('marketing', true));
    await send('post', '/me/consents', cookie, consent('marketing', false));
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS total FROM consents');
    expect(Number(rows[0]?.['total'])).toBe(3);
    const list = await send('get', '/me/consents', cookie);
    expect(list.status).toBe(200);
    expectMatchesOpenApi(list, 'customers', 'getMeConsents');
    const byKind = Object.fromEntries(
      (list.body.consents as { kind: string; granted: boolean }[]).map((c) => [c.kind, c.granted]),
    );
    expect(byKind).toEqual({ privacy: true, marketing: false });
  });

  it('keeps an older consent valid with its version after the published version is raised', async () => {
    const cookie = await customerCookie(ANA);
    await send('post', '/me/consents', cookie, consent('privacy', true));
    const raised = createConsentsService({ pool: db.pool, policyVersion: '2027-01' });
    const added = await raised.record(BAR_PRAZA_VENUE_ID, ANA, consent('marketing', true) as ConsentInput);
    expect(added?.policy_version).toBe('2027-01');
    const list = await raised.list(BAR_PRAZA_VENUE_ID, ANA);
    expect(list).toHaveLength(2);
    expect(list.find((item) => item.kind === 'privacy')).toMatchObject({ granted: true, policy_version: '2026-12' });
    expect(list.find((item) => item.kind === 'marketing')).toMatchObject({ granted: true, policy_version: '2027-01' });
  });

  it('answers 409 use_account_delete when the privacy consent is withdrawn and writes nothing', async () => {
    const cookie = await customerCookie(ANA);
    await send('post', '/me/consents', cookie, consent('privacy', true));
    const res = await send('post', '/me/consents', cookie, consent('privacy', false));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('use_account_delete');
    expect(res.body.error.message).toContain('DELETE /me');
    expectMatchesOpenApi(res, 'customers', 'postMeConsents');
    expect(await events('consent.changed')).toHaveLength(1);
    expect((await send('get', '/me/consents', cookie)).body.consents).toHaveLength(1);
  });

  it('keeps the consents of each customer apart', async () => {
    await send('post', '/me/consents', await customerCookie(ANA), consent('push', true));
    expect((await send('get', '/me/consents', await customerCookie(LUIS))).body.consents).toEqual([]);
  });

  it.each([
    ['a kind that does not exist', consent('cookies', true)],
    ['a granted that is not a boolean', consent('push', 'yes')],
    ['a missing policy version', { kind: 'push', granted: true, source: 'pwa' }],
    ['a source that is not web, pwa or account', consent('push', true, { source: 'phone' })],
    ['an empty policy version', consent('push', true, { policy_version: '' })],
    ['an extra field', consent('push', true, { ip: '1.2.3.4' })],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const res = await send('post', '/me/consents', await customerCookie(ANA), body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('refuses a write without the CSRF pair, a staff token and no session', async () => {
    expect((await send('post', '/me/consents', await customerCookie(ANA), consent('push', true), false)).status).toBe(
      403,
    );
    const staff = `bp_customer=${await jwks.signStaffToken({ role: 'owner', perms: ['customers.view'] })}; bp_csrf=t`;
    expect((await send('post', '/me/consents', staff, consent('push', true))).status).toBe(401);
    expect((await send('get', '/me/consents', null)).status).toBe(401);
  });
});
