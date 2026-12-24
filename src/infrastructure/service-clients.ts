import { z } from 'zod';
import type {
  AccountProfile,
  CustomerOrder,
  DataService,
  OrdersReader,
  ProfileReader,
  ServiceDataReader,
} from '../ports/clients.js';

type GetToken = (scope: string) => Promise<string>;

const ordersBody = z.object({
  orders: z.array(
    z.object({
      id: z.string(),
      number: z.string(),
      status: z.string(),
      channel: z.string(),
      customer_name: z.string().nullable(),
      total_cents: z.number(),
      placed_at: z.string(),
      pickup_at: z.string().nullable(),
      items: z.array(z.object({ name: z.string(), qty: z.number(), price_cents: z.number() })),
    }),
  ),
});

const profileBody = z.object({
  id: z.string(),
  email: z.string(),
  display_name: z.string(),
  phone: z.string().nullable(),
  locale: z.enum(['es', 'gl']),
});

const serviceDataBody = z.record(z.string(), z.array(z.unknown()));

/** Payments gets the order ids in the address, which has a size limit. */
const ORDERS_PER_CALL = 200;

const PLAIN_ID = /^[A-Za-z0-9-]{1,36}$/;

async function readJson(url: string, token: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  if (response.status >= 500) throw new Error(`${url} answered ${String(response.status)}`);
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** Reads the orders of an account from ordering with a customers.orders token. */
export function createOrdersReader(settings: { orderingUrl: string; getServiceToken: GetToken }): OrdersReader {
  return {
    async ordersOf(userId): Promise<CustomerOrder[]> {
      if (!PLAIN_ID.test(userId)) throw new Error('user id is not a plain id');
      const token = await settings.getServiceToken('customers.orders');
      const { status, body } = await readJson(`${settings.orderingUrl}/internal/customers/${userId}/orders`, token);
      if (status !== 200) throw new Error(`ordering answered ${String(status)}`);
      return ordersBody.parse(body).orders;
    },
  };
}

/** Reads the profile of an account from identity with a customers.read token. */
export function createProfileReader(settings: { identityUrl: string; getServiceToken: GetToken }): ProfileReader {
  return {
    async profileOf(userId): Promise<AccountProfile | null> {
      if (!PLAIN_ID.test(userId)) throw new Error('user id is not a plain id');
      const token = await settings.getServiceToken('customers.read');
      const { status, body } = await readJson(`${settings.identityUrl}/internal/customers/${userId}`, token);
      if (status === 404) return null;
      if (status !== 200) throw new Error(`identity answered ${String(status)}`);
      return profileBody.parse(body);
    },
  };
}

/** Reads what each service keeps about an account with a customers.data token. It fails when one does not answer, so no export is incomplete. */
export function createServiceDataReader(settings: {
  urls: Record<DataService, string>;
  getServiceToken: GetToken;
}): ServiceDataReader {
  async function read(service: DataService, userId: string, query = ''): Promise<Record<string, unknown[]>> {
    const token = await settings.getServiceToken('customers.data');
    const { status, body } = await readJson(
      `${settings.urls[service]}/internal/customers/${userId}/data${query}`,
      token,
    );
    if (status !== 200) throw new Error(`${service} answered ${String(status)}`);
    return serviceDataBody.parse(body);
  }

  async function readPayments(userId: string, orderIds: string[]): Promise<Record<string, unknown[]>> {
    const data: Record<string, unknown[]> = {};
    for (let start = 0; start === 0 || start < orderIds.length; start += ORDERS_PER_CALL) {
      const ids = orderIds.slice(start, start + ORDERS_PER_CALL).join(',');
      const part = await read('payments', userId, `?order_ids=${ids}`);
      for (const [name, rows] of Object.entries(part)) {
        data[name] = name === 'saved_cards' ? rows : [...(data[name] ?? []), ...rows];
      }
    }
    return data;
  }

  return {
    async dataOf(userId, orderIds) {
      if (!PLAIN_ID.test(userId)) throw new Error('user id is not a plain id');
      const [payments, notify, growth, booking, channels] = await Promise.all([
        readPayments(userId, orderIds),
        read('notify', userId),
        read('growth', userId),
        read('booking', userId),
        read('channels', userId),
      ]);
      return { payments, notify, growth, booking, channels };
    },
  };
}
