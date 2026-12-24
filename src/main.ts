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
import { createDataRequestsService } from './application/data-requests.service.js';
import { createPreferencesService } from './application/preferences.service.js';
import { forgetOldGuests } from './application/retention.js';
import { createS3Store } from './adapters/s3-store.js';
import { loadCustomersConfig } from './config.js';
import { startCustomersConsumer } from './consumers/customers.consumer.js';
import { startDailyJob } from './infrastructure/daily-job.js';
import { createOrdersReader, createProfileReader, createServiceDataReader } from './infrastructure/service-clients.js';

const config = loadCustomersConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();

const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: config.STAFF_COOKIE,
  customerCookie: config.CUSTOMER_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'customers',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const customers = createCustomersService({ pool, venueId: config.VENUE_ID, pepper: config.CUSTOMER_PHONE_PEPPER });
const dataRequests = createDataRequestsService({
  pool,
  venueId: config.VENUE_ID,
  orders: createOrdersReader({ orderingUrl: config.ORDERING_URL, getServiceToken: auth.getServiceToken }),
  profiles: createProfileReader({ identityUrl: config.IDENTITY_URL, getServiceToken: auth.getServiceToken }),
  serviceData: createServiceDataReader({
    urls: {
      payments: config.PAYMENTS_URL,
      notify: config.NOTIFY_URL,
      growth: config.GROWTH_URL,
      booking: config.BOOKING_URL,
      channels: config.CHANNELS_URL,
    },
    getServiceToken: auth.getServiceToken,
  }),
  store: createS3Store({
    endpoint: config.S3_ENDPOINT,
    bucket: config.S3_BUCKET,
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  }),
  publicUrl: config.PUBLIC_URL.replace(/\/$/, ''),
});
const consumer = await startCustomersConsumer({ broker, pool, logger, customers, dataRequests });
const sweeper = setInterval(() => {
  dataRequests.sweep().catch((error: unknown) => logger.error({ err: error }, 'data request sweep failed'));
}, config.SWEEP_MS);
sweeper.unref();
const retention = startDailyJob({
  name: 'retention',
  isOn: config.RETENTION === 'on',
  logger,
  run: () => forgetOldGuests(pool, config.GUEST_RETENTION_MONTHS),
});

const app = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  customers,
  dataRequests,
  preferences: createPreferencesService({ pool }),
  consents: createConsentsService({ pool, policyVersion: config.POLICY_VERSION }),
  venueId: config.VENUE_ID,
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
  auth,
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [
    consumer,
    relay,
    { stop: () => Promise.resolve(clearInterval(sweeper)) },
    retention,
    { stop: () => broker.close() },
    { stop: async () => valkey.disconnect() },
  ],
});
