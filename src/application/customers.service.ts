import { randomUUID } from 'node:crypto';
import { createOutbox, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { hashPhone, maskEmail, maskPhone, normalizePhone } from '../domain/customer.js';
import {
  addItems,
  addOrder,
  findCustomer,
  findForUpdate,
  insertCustomer,
  listCustomers,
  usualItems,
  type CustomerRow,
} from '../infrastructure/customers.repository.js';

export interface OrderCreated {
  venue_id: string;
  occurred_at: string;
  data: {
    customer_id?: string | null | undefined;
    customer_name?: string | null | undefined;
    customer_phone?: string | null | undefined;
    customer_email?: string | null | undefined;
    items?: { variant_id: string; name: string; qty: number }[] | undefined;
  };
}

export interface ListQuery {
  venueId?: string;
  kind?: 'account' | 'guest' | undefined;
  q?: string | undefined;
  cursor?: string | undefined;
  limit?: number;
}

export class InvalidCursorError extends Error {}

function summary(row: CustomerRow) {
  return {
    id: row.id,
    name: row.name,
    kind: row.user_id === null ? ('guest' as const) : ('account' as const),
    phone_masked: maskPhone(row.phone_last3),
    email_masked: maskEmail(row.email),
    orders_count: row.orders_count,
    last_order_at: row.last_order_at.toISOString(),
  };
}

function encodeCursor(row: CustomerRow): string {
  return Buffer.from(`${row.last_order_at.toISOString()}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { lastOrderAt: Date; id: string } {
  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const lastOrderAt = new Date(at);
  if (Number.isNaN(lastOrderAt.getTime()) || id.length === 0) throw new InvalidCursorError('invalid cursor');
  return { lastOrderAt, id };
}

/** Keeps one customer record per person who orders, built from order.created, and answers the staff list. */
export function createCustomersService(deps: { pool: DbPool; venueId: string; pepper: string }) {
  const outbox = createOutbox({ producer: 'customers', venueId: deps.venueId });

  return {
    /** Creates or updates the customer of one order on the consumer's transaction. */
    async recordOrder(tx: PoolConnection, event: OrderCreated): Promise<void> {
      if (event.venue_id !== deps.venueId) return;
      const data = event.data;
      const phone = normalizePhone(data.customer_phone);
      const order = {
        userId: data.customer_id ?? null,
        phoneHash: phone === null ? null : hashPhone(phone, deps.pepper),
        phoneLast3: phone === null ? null : phone.slice(-3),
        email: data.customer_email ? data.customer_email.trim().toLowerCase() : null,
        name: data.customer_name ? data.customer_name.trim().slice(0, 80) : null,
        orderedAt: new Date(event.occurred_at),
      };
      const found = await findForUpdate(tx, deps.venueId, order);
      let customerId = found?.id;
      if (customerId === undefined) {
        customerId = randomUUID();
        await insertCustomer(tx, { ...order, id: customerId, venueId: deps.venueId });
        await outbox.enqueue(tx, 'customer.created', {
          customer_id: customerId,
          venue_id: deps.venueId,
          has_account: order.userId !== null,
        });
      } else {
        await addOrder(tx, customerId, order);
      }
      await addItems(tx, customerId, data.items ?? []);
    },

    async list(query: ListQuery) {
      const limit = query.limit ?? 50;
      const q = query.q?.trim();
      const isLast3 = q !== undefined && /^\d{3}$/.test(q);
      const rows = await listCustomers(deps.pool, {
        venueId: query.venueId ?? deps.venueId,
        kind: query.kind,
        last3: isLast3 ? q : undefined,
        name: isLast3 || !q ? undefined : q,
        after: query.cursor ? decodeCursor(query.cursor) : undefined,
        limit: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        items: page.map(summary),
        next_cursor: rows.length > limit && last ? encodeCursor(last) : null,
      };
    },

    async detail(venueId: string, id: string) {
      const row = await findCustomer(deps.pool, venueId, id);
      if (!row) return null;
      return {
        ...summary(row),
        first_order_at: row.first_order_at.toISOString(),
        usual_items: await usualItems(deps.pool, row.id),
      };
    },
  };
}

export type CustomersService = ReturnType<typeof createCustomersService>;
