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
};

describe('loadCustomersConfig', () => {
  it('reads the customers settings', () => {
    const config = loadCustomersConfig(base);
    expect(config.CUSTOMER_PHONE_PEPPER).toHaveLength(39);
    expect(config.STAFF_COOKIE).toBe('__Host-bp_s_at');
    expect(config.CUSTOMER_COOKIE).toBe('__Host-bp_c_at');
    expect(config.CSRF_COOKIE).toBe('__Host-bp_csrf');
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://bp.localhost', 'https://admin.localhost']);
  });

  it('refuses a missing or short phone pepper', () => {
    expect(() => loadCustomersConfig({ ...base, CUSTOMER_PHONE_PEPPER: '' })).toThrow();
    expect(() => loadCustomersConfig({ ...base, CUSTOMER_PHONE_PEPPER: 'short' })).toThrow();
  });
});
