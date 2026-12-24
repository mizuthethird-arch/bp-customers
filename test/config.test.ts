import { describe, expect, it } from 'vitest';
import { loadCustomersConfig } from '../src/config.js';

const base = {
  SERVICE_NAME: 'bp-customers',
  DB_HOST: 'mysql',
  DB_NAME: 'customers',
  DB_USER: 'customers',
  DB_PASSWORD: 'secret',
  RABBITMQ_URL: 'amqp://customers:customers@rabbitmq:5672/bp',
  VENUE_ID: '11111111-1111-1111-1111-111111111111',
  VALKEY_URL: 'redis://valkey:6379',
  JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
  JWT_ISSUER: 'https://identity.barpraza.test',
  CSRF_ALLOWED_ORIGINS: 'https://bp.localhost, https://admin.localhost',
  CUSTOMER_PHONE_PEPPER: 'a-pepper-of-at-least-32-characters-long',
  IDENTITY_URL: 'http://identity:3000',
  ORDERING_URL: 'http://ordering:3000',
  PAYMENTS_URL: 'http://payments:3000',
  NOTIFY_URL: 'http://notify:3000',
  GROWTH_URL: 'http://growth:3000',
  BOOKING_URL: 'http://booking:3000',
  CHANNELS_URL: 'http://channels:3000',
  SERVICE_CLIENT_SECRET: 'secret',
  PUBLIC_URL: 'https://bp.localhost',
  S3_ENDPOINT: 'http://seaweedfs:8333',
  S3_BUCKET: 'bp-exports',
  S3_ACCESS_KEY_ID: 'bp-customers',
  S3_SECRET_ACCESS_KEY: 'bp-customers-dev-only',
};

describe('loadCustomersConfig', () => {
  it('reads the customers settings', () => {
    const config = loadCustomersConfig(base);
    expect(config.CUSTOMER_PHONE_PEPPER).toHaveLength(39);
    expect(config.STAFF_COOKIE).toBe('__Host-bp_s_at');
    expect(config.CUSTOMER_COOKIE).toBe('__Host-bp_c_at');
    expect(config.SWEEP_MS).toBe(30_000);
    expect(config.S3_BUCKET).toBe('bp-exports');
    expect(config.CSRF_COOKIE).toBe('__Host-bp_csrf');
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://bp.localhost', 'https://admin.localhost']);
    expect(config.POLICY_VERSION).toBe('2027-01');
  });

  it('reads the policy version and refuses a bad one', () => {
    expect(loadCustomersConfig({ ...base, POLICY_VERSION: '2027-03' }).POLICY_VERSION).toBe('2027-03');
    expect(() => loadCustomersConfig({ ...base, POLICY_VERSION: 'v1' })).toThrow();
  });

  it.each(['PAYMENTS_URL', 'NOTIFY_URL', 'GROWTH_URL', 'BOOKING_URL', 'CHANNELS_URL'])('needs %s', (name) => {
    expect(() => loadCustomersConfig({ ...base, [name]: '' })).toThrow();
  });

  it('keeps the retention off and guests for 12 months by default', () => {
    expect(loadCustomersConfig(base)).toMatchObject({ RETENTION: 'off', GUEST_RETENTION_MONTHS: 12 });
  });

  it.each(['on', 'off'])('reads the retention %s', (value) => {
    expect(loadCustomersConfig({ ...base, RETENTION: value }).RETENTION).toBe(value);
  });

  it.each(['true', 'ON', '1'])('refuses the retention %s', (value) => {
    expect(() => loadCustomersConfig({ ...base, RETENTION: value })).toThrow();
  });

  it('reads the months a guest is kept', () => {
    expect(loadCustomersConfig({ ...base, GUEST_RETENTION_MONTHS: '1' }).GUEST_RETENTION_MONTHS).toBe(1);
  });

  it.each(['0', '-1', '1.5', 'many'])('refuses to keep a guest %s months', (value) => {
    expect(() => loadCustomersConfig({ ...base, GUEST_RETENTION_MONTHS: value })).toThrow();
  });

  it('refuses a missing or short phone pepper', () => {
    expect(() => loadCustomersConfig({ ...base, CUSTOMER_PHONE_PEPPER: '' })).toThrow();
    expect(() => loadCustomersConfig({ ...base, CUSTOMER_PHONE_PEPPER: 'short' })).toThrow();
  });
});
