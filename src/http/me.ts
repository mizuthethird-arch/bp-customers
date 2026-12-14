import type { createAuth } from '@barpraza/service-kit';
import type { Express, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { ConsentsService } from '../application/consents.service.js';
import type { PreferencesService } from '../application/preferences.service.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

const ALLERGENS = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soy',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame',
  'sulphites',
  'lupin',
  'molluscs',
] as const;

const preferencesInput = z
  .strictObject({
    notify_ready: z.boolean(),
    preferred_payment: z.enum(['at_pickup', 'card']),
    language: z.enum(['es', 'gl']),
    allergen_filter: z
      .array(z.enum(ALLERGENS))
      .max(ALLERGENS.length)
      .refine((codes) => new Set(codes).size === codes.length),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0);

const consentInput = z.strictObject({
  kind: z.enum(['privacy', 'marketing', 'push']),
  granted: z.boolean(),
  policy_version: z.string().min(1).max(20),
  source: z.enum(['web', 'pwa', 'account']),
});

export interface MeDeps {
  preferences: PreferencesService;
  consents: ConsentsService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireCustomer'>;
  csrf: CsrfOptions;
  venueId: string;
}

function refuse(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

const userOf = (res: Response): string => (res.locals.customer as { userId: string }).userId;

/** Registers the preferences and consents of the signed-in customer. Answers are never cached and writes need the CSRF pair. */
export function registerMeRoutes(app: Express, deps: MeDeps): void {
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  const signedIn = [noStore, deps.auth.requireCustomer()];
  const write = [noStore, requireCsrf(deps.csrf), deps.auth.requireCustomer()];

  app.get('/api/v1/me/preferences', ...signedIn, async (_req: Request, res: Response) => {
    res.json(await deps.preferences.read(deps.venueId, userOf(res)));
  });

  app.patch('/api/v1/me/preferences', ...write, async (req: Request, res: Response) => {
    const parsed = preferencesInput.safeParse(req.body);
    if (!parsed.success)
      return refuse(
        res,
        400,
        'validation_error',
        'Send at least one of notify_ready, preferred_payment, language and allergen_filter with valid values.',
      );
    res.json(await deps.preferences.change(deps.venueId, userOf(res), parsed.data));
  });

  app.get('/api/v1/me/consents', ...signedIn, async (_req: Request, res: Response) => {
    res.json({ consents: await deps.consents.list(deps.venueId, userOf(res)) });
  });

  app.post('/api/v1/me/consents', ...write, async (req: Request, res: Response) => {
    const parsed = consentInput.safeParse(req.body);
    if (!parsed.success)
      return refuse(res, 400, 'validation_error', 'kind, granted, policy_version and source are required.');
    const saved = await deps.consents.record(deps.venueId, userOf(res), parsed.data);
    if (saved === null)
      return refuse(
        res,
        409,
        'use_account_delete',
        'The privacy consent cannot be withdrawn on its own. Delete the account with DELETE /me.',
      );
    res.status(201).json(saved);
  });
}
