import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createS3Store } from '../src/adapters/s3-store.js';
import { createOrdersReader, createProfileReader } from '../src/infrastructure/service-clients.js';
import { startFakeS3, type FakeS3 } from './support/fake-s3.js';

const ORDER = {
  id: 'o-1',
  number: '#1',
  status: 'collected',
  channel: 'app',
  customer_name: 'Ana',
  total_cents: 1250,
  placed_at: '2026-12-01T12:00:00.000Z',
  pickup_at: null,
  items: [{ name: 'Tortilla', qty: 1, price_cents: 1250 }],
};
const PROFILE = { id: 'u-1', email: 'ana@example.com', display_name: 'Ana', phone: null, locale: 'es' };

let server: Server;
let url: string;
let fake: FakeS3;
const calls: { path: string; authorization: string | undefined }[] = [];
const ordersStatus = 200;
let ordersBody: unknown = { orders: [ORDER] };

beforeAll(async () => {
  server = createServer((req, res) => {
    calls.push({ path: String(req.url), authorization: req.headers.authorization });
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (req.url?.startsWith('/internal/customers/u-1/orders')) return send(ordersStatus, ordersBody);
    if (req.url === '/internal/customers/u-4/orders') return void res.writeHead(200).end('not json');
    if (req.url === '/internal/customers/u-1') return send(200, PROFILE);
    if (req.url === '/internal/customers/u-2') return send(404, { error: { code: 'not_found', message: 'nope' } });
    if (req.url === '/internal/customers/u-3') return send(403, {});
    return send(503, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  fake = await startFakeS3('bp-exports');
});
afterAll(async () => {
  await fake.stop();
  await new Promise((resolve) => server.close(resolve));
});

const getServiceToken = (scope: string) => Promise.resolve(`token-for-${scope}`);

describe('the orders reader', () => {
  const reader = () => createOrdersReader({ orderingUrl: url, getServiceToken });

  it('asks ordering with a customers.orders token and answers the orders', async () => {
    expect(await reader().ordersOf('u-1')).toEqual([ORDER]);
    expect(calls.at(-1)).toEqual({
      path: '/internal/customers/u-1/orders',
      authorization: 'Bearer token-for-customers.orders',
    });
  });

  it('fails on a refusal, on a server error, on a body that is not orders and on an id that is not plain', async () => {
    await expect(reader().ordersOf('u-3')).rejects.toThrow();
    await expect(reader().ordersOf('u-9')).rejects.toThrow('503');
    ordersBody = { orders: 'none' };
    await expect(reader().ordersOf('u-1')).rejects.toThrow();
    ordersBody = { orders: [ORDER] };
    await expect(reader().ordersOf('../x')).rejects.toThrow('plain id');
    await expect(reader().ordersOf('u-4')).rejects.toThrow();
  });
});

describe('the profile reader', () => {
  const reader = () => createProfileReader({ identityUrl: url, getServiceToken });

  it('asks identity with a customers.read token', async () => {
    expect(await reader().profileOf('u-1')).toEqual(PROFILE);
    expect(calls.at(-1)?.authorization).toBe('Bearer token-for-customers.read');
  });

  it('answers null for an unknown account and fails on a refusal or an id that is not plain', async () => {
    expect(await reader().profileOf('u-2')).toBeNull();
    await expect(reader().profileOf('u-3')).rejects.toThrow('403');
    await expect(reader().profileOf('a/b')).rejects.toThrow('plain id');
  });
});

describe('the S3 store', () => {
  const store = () =>
    createS3Store({ endpoint: fake.url, bucket: 'bp-exports', accessKeyId: 'k', secretAccessKey: 's' });

  it('puts, gets and removes a file', async () => {
    await store().put('exports/a.zip', new Uint8Array([1, 2, 3]));
    expect([...((await store().get('exports/a.zip')) as Uint8Array)]).toEqual([1, 2, 3]);
    await store().remove('exports/a.zip');
    expect(await store().get('exports/a.zip')).toBeNull();
  });

  it('answers null for a file that is not there and fails on any other error', async () => {
    expect(await store().get('exports/none.zip')).toBeNull();
    await expect(store().get('boom')).rejects.toThrow();
  });
});
