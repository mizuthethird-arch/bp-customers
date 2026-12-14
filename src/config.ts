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
    },
    source,
  );
}
