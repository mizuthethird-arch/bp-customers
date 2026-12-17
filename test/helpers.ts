import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { createConsentsService } from '../src/application/consents.service.js';
import { createCustomersService } from '../src/application/customers.service.js';
import { createPreferencesService } from '../src/application/preferences.service.js';

export const VENUE_ID = BAR_PRAZA_VENUE_ID;
export const PEPPER = 'a-pepper-of-at-least-32-characters-long';
const ISSUER = 'https://identity.test';

export const broker = {
  channel: () => Promise.resolve({ close: () => Promise.resolve() }),
} as unknown as Broker;

/** A local JWKS server that signs staff tokens shaped like the ones identity issues. */
export async function startIdentity() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    auth: createAuth({
      jwksUrl: url,
      issuer: ISSUER,
      staffCookie: '__Host-bp_s_at',
      denylist: { has: () => Promise.resolve(false) },
    }),
    sign: (permissions: string[], venueId = VENUE_ID) =>
      new SignJWT({ venue_id: venueId, role: 'owner', permissions })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('staff')
        .setSubject('user-1')
        .setExpirationTime('10m')
        .sign(privateKey),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

export const noRequests = {
  requestExport: () => Promise.reject(new Error('not used')),
  openErasure: () => Promise.reject(new Error('not used')),
  list: () => Promise.resolve([]),
  resolve: () => Promise.reject(new Error('not used')),
  recordReply: () => Promise.resolve(),
  download: () => Promise.resolve(null),
  sweep: () => Promise.resolve(),
};

export function testService(pool: DbPool) {
  return createCustomersService({ pool, venueId: VENUE_ID, pepper: PEPPER });
}

/** The app under test, wired like main.ts. */
export function testApp(identity: Identity, pool: DbPool): Express {
  return buildApp({
    serviceName: 'bp-customers',
    pool,
    logger: createLogger('silent'),
    broker,
    customers: testService(pool),
    dataRequests: noRequests,
    preferences: createPreferencesService({ pool }),
    consents: createConsentsService({ pool, policyVersion: '2026-12' }),
    venueId: VENUE_ID,
    csrf: { allowedOrigins: ['https://bp.localhost'], cookieName: 'bp_csrf' },
    auth: identity.auth,
  });
}

/** A GET with a staff session cookie. */
export function asStaff(app: Express, path: string, token: string) {
  return request(app).get(path).set('Cookie', `__Host-bp_s_at=${token}`);
}

/** An order.created envelope as ordering publishes it. */
export function orderCreated(data: Record<string, unknown> = {}, occurredAt = '2026-12-01T12:00:00.000Z') {
  return {
    id: randomUUID(),
    type: 'order.created' as const,
    occurred_at: occurredAt,
    producer: 'ordering' as const,
    venue_id: VENUE_ID,
    data: {
      order_id: randomUUID(),
      number: 1,
      channel: 'app',
      total_cents: 1250,
      pickup_at: '2026-12-01T12:30:00.000Z',
      customer_email: null,
      customer_id: null,
      locale: 'es' as const,
      customer_name: 'Ana',
      customer_phone: null,
      items: [{ variant_id: 'v-pulpo', name: 'Pulpo á feira', qty: 1 }],
      ...data,
    },
  };
}
