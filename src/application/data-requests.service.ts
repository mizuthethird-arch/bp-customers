import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createAudit, createOutbox, withTransaction, type DbPool } from '@barpraza/service-kit';
import { strToU8, zipSync } from 'fflate';
import type { PoolConnection } from 'mysql2/promise';
import {
  dueAt,
  hasOpenOrder,
  linkExpiresAt,
  mayResolve,
  REPLIERS,
  type DataRequestStatus,
} from '../domain/data-request.js';
import { latestConsents } from '../infrastructure/consents.repository.js';
import {
  addReply,
  eraseOwnData,
  expiredLinks,
  findOpenLink,
  findOpenRequest,
  insertExportLink,
  insertRequest,
  listRequests,
  markLinkUsed,
  publicView,
  readRequest,
  repliedServices,
  setStatus,
  waitingErasures,
  type DataRequest,
  type StoredRequest,
} from '../infrastructure/data-requests.repository.js';
import { readPreferences, DEFAULT_PREFERENCES } from '../infrastructure/preferences.repository.js';
import type { Db } from '../infrastructure/customers.repository.js';
import type { ObjectStore, OrdersReader, ProfileReader, ServiceDataReader } from '../ports/clients.js';
import { customerIdOf } from '../infrastructure/consents.repository.js';
import { usualItems } from '../infrastructure/customers.repository.js';

export interface DataRequestsDeps {
  pool: DbPool;
  venueId: string;
  orders: OrdersReader;
  profiles: ProfileReader;
  serviceData: ServiceDataReader;
  store: ObjectStore;
  /** Where a customer opens the export link, without a trailing slash. */
  publicUrl: string;
  now?: () => Date;
}

export type ExportOutcome = { request: DataRequest } | { conflict: 'request_open' } | { missing: true };

export type ResolveOutcome = { request: DataRequest } | { missing: true } | { conflict: 'invalid_state' };

export interface StaffActor {
  userId: string;
  requestId: string;
}

export interface DataRequestsService {
  /** Builds the export of one account, stores it and mails a link that works once during 7 days. */
  requestExport(userId: string): Promise<ExportOutcome>;
  /** Opens the erasure of one account, or answers the one already open. It waits while an order is open. */
  openErasure(userId: string): Promise<DataRequest>;
  list(status?: DataRequestStatus): Promise<DataRequest[]>;
  resolve(
    actor: StaffActor,
    id: string,
    patch: { status: 'done' | 'rejected'; note?: string | undefined },
  ): Promise<ResolveOutcome>;
  /** Counts the answer of one service; the request is closed when every service has answered. */
  recordReply(tx: PoolConnection, requestId: string, service: string): Promise<void>;
  /** Gives the file of an export link once; null for an unknown, used or expired link. */
  download(token: string): Promise<Uint8Array | null>;
  /** Starts the erasures whose orders ended and closes the export links that expired. */
  sweep(): Promise<void>;
}

const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** The access and erasure requests of customers (GDPR). */
export function createDataRequestsService(deps: DataRequestsDeps): DataRequestsService {
  const { pool, venueId } = deps;
  const now = deps.now ?? ((): Date => new Date());
  const outbox = createOutbox({ producer: 'customers', venueId });
  const audit = createAudit(outbox);

  async function nameOf(db: Db, userId: string): Promise<string | null> {
    const [rows] = await db.query<import('mysql2/promise').RowDataPacket[]>(
      'SELECT name FROM customers WHERE venue_id = ? AND user_id = ?',
      [venueId, userId],
    );
    return rows[0] === undefined || rows[0]['name'] === null ? null : String(rows[0]['name']);
  }

  /** Starts the erasure on the transaction: customers erases its own data, then asks the other services. */
  async function startErasure(tx: PoolConnection, request: StoredRequest, orderIds: string[]): Promise<void> {
    await eraseOwnData(tx, venueId, request.user_id);
    await outbox.enqueue(tx, 'customer.erasure_requested', {
      customer_id: request.user_id,
      request_id: request.id,
      due_at: request.due_at,
      order_ids: orderIds,
    });
    await setStatus(tx, request.id, 'processing');
  }

  return {
    async requestExport(userId) {
      const profile = await deps.profiles.profileOf(userId);
      if (profile === null) return { missing: true };
      const at = now();
      const orders = await deps.orders.ordersOf(userId);
      const kept = await deps.serviceData.dataOf(
        userId,
        orders.map((order) => order.id),
      );
      const customerId = await customerIdOf(pool, venueId, userId);
      const files = {
        'perfil.json': { ...profile },
        'preferencias.json': (await readPreferences(pool, venueId, userId)) ?? DEFAULT_PREFERENCES,
        'consentimientos.json': await latestConsents(pool, venueId, userId),
        'pedidos.json': orders,
        'habituales.json': customerId === null ? [] : await usualItems(pool, customerId),
        'pagos.json': kept.payments,
        'avisos.json': kept.notify,
        'fidelidad.json': kept.growth,
        'lista-de-espera.json': kept.booking,
        'whatsapp.json': kept.channels,
      };
      const zip = zipSync(
        Object.fromEntries(
          Object.entries(files).map(([name, value]) => [name, strToU8(JSON.stringify(value, null, 2))]),
        ),
      );
      const token = randomBytes(32).toString('base64url');
      const storageKey = `exports/${randomUUID()}.zip`;
      await deps.store.put(storageKey, zip);
      const expiresAt = linkExpiresAt(at);
      const outcome = await withTransaction(pool, async (tx): Promise<ExportOutcome> => {
        if ((await findOpenRequest(tx, venueId, userId, 'access')) !== null) return { conflict: 'request_open' };
        const id = randomUUID();
        await insertRequest(tx, {
          id,
          venueId,
          userId,
          kind: 'access',
          status: 'processing',
          name: profile.display_name,
          dueAt: dueAt(at),
        });
        await insertExportLink(tx, { tokenHash: sha256(token), requestId: id, storageKey, expiresAt });
        await outbox.enqueue(tx, 'customer.export_ready', {
          customer_id: userId,
          email: profile.email,
          export_url: `${deps.publicUrl}/api/v1/data-exports/${token}`,
          expires_at: expiresAt.toISOString(),
          locale: profile.locale,
        });
        return { request: publicView((await readRequest(tx, venueId, id)) as StoredRequest) };
      });
      if ('conflict' in outcome) await deps.store.remove(storageKey);
      return outcome;
    },

    async openErasure(userId) {
      const orders = await deps.orders.ordersOf(userId);
      const at = now();
      return withTransaction(pool, async (tx) => {
        const open = await findOpenRequest(tx, venueId, userId, 'erasure');
        if (open !== null) return publicView(open);
        const id = randomUUID();
        await insertRequest(tx, {
          id,
          venueId,
          userId,
          kind: 'erasure',
          status: hasOpenOrder(orders) ? 'waiting' : 'pending',
          name: await nameOf(tx, userId),
          dueAt: dueAt(at),
        });
        const request = (await readRequest(tx, venueId, id)) as StoredRequest;
        if (request.status === 'pending')
          await startErasure(
            tx,
            request,
            orders.map((order) => order.id),
          );
        return publicView((await readRequest(tx, venueId, id)) as StoredRequest);
      });
    },

    async list(status) {
      return (await listRequests(pool, venueId, status)).map(publicView);
    },

    resolve(actor, id, patch) {
      return withTransaction(pool, async (tx): Promise<ResolveOutcome> => {
        const request = await readRequest(tx, venueId, id, true);
        if (request === null) return { missing: true };
        if (!mayResolve(request.kind, request.status, patch.status)) return { conflict: 'invalid_state' };
        await setStatus(tx, id, patch.status, { by: actor.userId, note: patch.note ?? null });
        await audit(tx, {
          actor_kind: 'staff',
          actor_id: actor.userId,
          action: 'customers.data_request_resolved',
          entity: 'data_request',
          entity_id: id,
          data: { kind: request.kind, from: request.status, to: patch.status },
          request_id: actor.requestId,
        });
        return { request: publicView((await readRequest(tx, venueId, id)) as StoredRequest) };
      });
    },

    async recordReply(tx, requestId, service) {
      const request = await readRequest(tx, venueId, requestId, true);
      if (request === null || request.kind !== 'erasure') return;
      await addReply(tx, requestId, service);
      const replied = await repliedServices(tx, requestId);
      if (request.status === 'processing' && REPLIERS.every((name) => replied.includes(name))) {
        await setStatus(tx, requestId, 'done');
        await audit(tx, {
          actor_kind: 'system',
          action: 'customers.erasure_done',
          entity: 'data_request',
          entity_id: requestId,
          data: { services: replied.sort().join(',') },
        });
      }
    },

    async download(token) {
      const hash = sha256(token);
      const link = await withTransaction(pool, async (tx) => {
        const found = await findOpenLink(tx, hash, now());
        if (found === null) return null;
        await markLinkUsed(tx, hash, now());
        await setStatus(tx, found.requestId, 'done');
        return found;
      });
      if (link === null) return null;
      const bytes = await deps.store.get(link.storageKey);
      await deps.store.remove(link.storageKey);
      return bytes;
    },

    async sweep() {
      for (const request of await waitingErasures(pool, venueId)) {
        const orders = await deps.orders.ordersOf(request.user_id);
        if (hasOpenOrder(orders)) continue;
        await withTransaction(pool, async (tx) => {
          const current = await readRequest(tx, venueId, request.id, true);
          if (current?.status === 'waiting')
            await startErasure(
              tx,
              current,
              orders.map((order) => order.id),
            );
        });
      }
      for (const link of await expiredLinks(pool, now())) {
        await withTransaction(pool, async (tx) => {
          await markLinkUsed(tx, link.tokenHash, now());
          await setStatus(tx, link.requestId, 'done', { note: 'link_expired' });
        });
        await deps.store.remove(link.storageKey);
      }
    },
  };
}
