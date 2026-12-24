import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-customers on top of the common ones. */
export function loadCustomersConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VENUE_ID: z.string().min(1),
      VALKEY_URL: z.url(),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CUSTOMER_COOKIE: z.string().min(1).default('__Host-bp_c_at'),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .transform((value) => value.split(',').map((origin) => origin.trim())),
      CUSTOMER_PHONE_PEPPER: z.string().min(32),
      IDENTITY_URL: z.url(),
      ORDERING_URL: z.url(),
      PAYMENTS_URL: z.url(),
      NOTIFY_URL: z.url(),
      GROWTH_URL: z.url(),
      BOOKING_URL: z.url(),
      CHANNELS_URL: z.url(),
      SERVICE_CLIENT_SECRET: z.string().min(1),
      PUBLIC_URL: z.url(),
      S3_ENDPOINT: z.url(),
      S3_BUCKET: z.string().min(1),
      S3_ACCESS_KEY_ID: z.string().min(1),
      S3_SECRET_ACCESS_KEY: z.string().min(1),
      POLICY_VERSION: z
        .string()
        .regex(/^\d{4}-\d{2}$/)
        .default('2027-01'),
      RETENTION: z.enum(['on', 'off']).default('off'),
      GUEST_RETENTION_MONTHS: z.coerce.number().int().positive().default(12),
      SWEEP_MS: z.coerce.number().int().min(1000).default(30_000),
    },
    source,
  );
}
