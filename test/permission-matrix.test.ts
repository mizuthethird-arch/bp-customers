import { createAuth, createLogger, type DbPool } from '@barpraza/service-kit';
import {
  checkPermissionMatrix,
  permissionCases,
  routesMissingFromContract,
  startTestJwks,
  type TestJwks,
} from '@barpraza/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createConsentsService } from '../src/application/consents.service.js';
import { createPreferencesService } from '../src/application/preferences.service.js';
import { broker, noRequests, testService, VENUE_ID } from './helpers.js';

const pool = { query: () => Promise.resolve([[{ ok: 1 }], []]) } as unknown as DbPool;

let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  app = buildApp({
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
    auth,
  });
});
afterAll(() => jwks.close());

describe('permission matrix generated from customers.yaml', () => {
  it('has cases for the guarded routes', () => {
    expect(permissionCases('customers').length).toBeGreaterThan(0);
  });

  it('refuses every caller the contract does not allow', async () => {
    expect(await checkPermissionMatrix(app, 'customers', jwks)).toEqual([]);
  });

  it('registers no route the contract does not declare', () => {
    expect(routesMissingFromContract(app, 'customers')).toEqual([]);
  });
});
