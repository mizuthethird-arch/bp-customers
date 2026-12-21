import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { createBroker, createLogger, type Broker, type Consumer } from '@barpraza/service-kit';
import { startMysql, startRabbit, type MysqlHandle, type RabbitHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CUSTOMERS_BINDINGS, CUSTOMERS_QUEUE, startCustomersConsumer } from '../src/consumers/customers.consumer.js';
import { orderCreated, testService, VENUE_ID } from './helpers.js';

let mysql: MysqlHandle;
let rabbit: RabbitHandle;
let db: TestDatabase;
let broker: Broker;
let consumer: Consumer;
const replies: unknown[][] = [];
const logs: string[] = [];

async function publish(event: { id: string; type: string }): Promise<void> {
  const channel = await broker.confirmChannel();
  channel.publish('bp.events', event.type, Buffer.from(JSON.stringify(event)), {
    persistent: true,
    messageId: event.id,
    contentType: 'application/json',
  });
  await channel.waitForConfirms();
  await channel.close();
}

async function count(): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COALESCE(SUM(orders_count), 0) AS n FROM customers');
  return Number(rows[0]?.['n']);
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('timed out');
}

beforeAll(async () => {
  mysql = await startMysql();
  rabbit = await startRabbit();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  broker = createBroker(rabbit.url, { declareExchanges: true });
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString());
      done();
    },
  });
  consumer = await startCustomersConsumer({
    broker,
    pool: db.pool,
    logger: createLogger('info', sink),
    customers: testService(db.pool),
    dataRequests: { recordReply: (...args) => replies.push(args) as unknown as Promise<void> },
  });
});

afterAll(async () => {
  await consumer.stop();
  await broker.close();
  await db.drop();
  await rabbit.stop();
  await mysql.stop();
});

describe('customers consumer', () => {
  it('listens on customers.events for order.created and erasure.done', () => {
    expect(CUSTOMERS_QUEUE).toBe('customers.events');
    expect(CUSTOMERS_BINDINGS).toEqual(['order.created', 'erasure.done']);
  });

  it('hands the answer of a service to the data requests', async () => {
    await publish({
      id: randomUUID(),
      type: 'erasure.done',
      occurred_at: '2026-12-14T12:00:00.000Z',
      producer: 'ordering',
      venue_id: VENUE_ID,
      data: { request_id: 'req-1', service: 'ordering' },
    } as never);
    await waitFor(() => replies.length === 1);
    expect(replies[0]?.slice(1)).toEqual(['req-1', 'ordering']);
  });

  it('records an order once even when the same message arrives twice', async () => {
    const event = orderCreated({ customer_phone: '600111222', customer_email: 'ana@example.test' });
    await publish(event);
    await publish(event);
    await waitFor(async () => (await count()) === 1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await count()).toBe(1);
  });

  it('records an order.created with a promotion', async () => {
    const before = await count();
    await publish(orderCreated({ promotion_id: 'promo-1', discount_cents: 200 }));
    await waitFor(async () => (await count()) === before + 1);
  });

  it('writes no phone, email or name to the logs', () => {
    const text = logs.join('');
    expect(text).not.toMatch(/600111222|ana@example\.test|Ana/);
  });
});
