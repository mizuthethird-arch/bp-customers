import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  createSessionDenylist,
  listenForShutdown,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { createConsentsService } from './application/consents.service.js';
import { createCustomersService } from './application/customers.service.js';
import { createPreferencesService } from './application/preferences.service.js';
import { loadCustomersConfig } from './config.js';
import { startCustomersConsumer } from './consumers/customers.consumer.js';

const config = loadCustomersConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();

const customers = createCustomersService({ pool, venueId: config.VENUE_ID, pepper: config.CUSTOMER_PHONE_PEPPER });
const consumer = await startCustomersConsumer({ broker, pool, logger, customers });

const app = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  customers,
  preferences: createPreferencesService({ pool }),
  consents: createConsentsService({ pool }),
  venueId: config.VENUE_ID,
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
  auth: createAuth({
    jwksUrl: config.JWKS_URL,
    issuer: config.JWT_ISSUER,
    staffCookie: config.STAFF_COOKIE,
    customerCookie: config.CUSTOMER_COOKIE,
    denylist: createSessionDenylist(valkey),
  }),
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [consumer, relay, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
