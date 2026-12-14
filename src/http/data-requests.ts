import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { DataRequestsService } from '../application/data-requests.service.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

const statusFilter = z.enum(['pending', 'waiting', 'processing', 'done', 'rejected']);
const patchInput = z.strictObject({
  status: z.enum(['done', 'rejected']),
  note: z.string().trim().max(300).optional(),
});
const erasureInput = z.strictObject({ user_id: z.string().min(1).max(36) });
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

export interface DataRequestDeps {
  requests: DataRequestsService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireCustomer' | 'requireService'>;
  csrf: CsrfOptions;
}

function refuse(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

/** Registers the access and erasure requests: the customer asks, the owner reads and closes, identity opens an erasure. */
export function registerDataRequestRoutes(app: Express, deps: DataRequestDeps): void {
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  const privacy = deps.auth.requireStaff('customers.privacy');
  const csrf = requireCsrf(deps.csrf);

  app.post(
    '/api/v1/me/data-export',
    noStore,
    csrf,
    deps.auth.requireCustomer(),
    async (_req: Request, res: Response) => {
      const userId = (res.locals.customer as { userId: string }).userId;
      const outcome = await deps.requests.requestExport(userId);
      if ('missing' in outcome) return refuse(res, 401, 'session_expired', 'Session expired');
      if ('conflict' in outcome) return refuse(res, 409, 'request_open', 'You already have an export on its way.');
      res.status(202).json(outcome.request);
    },
  );

  app.get('/api/v1/data-exports/:token', noStore, async (req: Request, res: Response) => {
    const token = String(req.params['token']);
    const bytes = TOKEN.test(token) ? await deps.requests.download(token) : null;
    if (bytes === null) return refuse(res, 404, 'not_found', 'The link is not valid or has expired.');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="bar-praza-mis-datos.zip"');
    res.send(Buffer.from(bytes));
  });

  app.get('/api/v1/data-requests', noStore, privacy, async (req: Request, res: Response) => {
    const status = req.query['status'] === undefined ? undefined : statusFilter.safeParse(req.query['status']);
    if (status !== undefined && !status.success)
      return refuse(res, 400, 'validation_error', 'status is pending, waiting, processing, done or rejected.');
    res.json({ requests: await deps.requests.list(status?.data) });
  });

  app.patch('/api/v1/data-requests/:id', noStore, csrf, privacy, async (req: Request, res: Response) => {
    const parsed = patchInput.safeParse(req.body);
    if (!parsed.success)
      return refuse(res, 400, 'validation_error', 'status is done or rejected and note is at most 300 characters.');
    const staff = res.locals.staff as StaffIdentity;
    const outcome = await deps.requests.resolve(
      { userId: staff.userId, requestId: String(req.get('x-request-id') ?? '') },
      String(req.params['id']).slice(0, 36),
      parsed.data,
    );
    if ('missing' in outcome) return refuse(res, 404, 'not_found', 'Request not found.');
    if ('conflict' in outcome)
      return refuse(res, 409, 'invalid_state', 'The request is closed or cannot be closed by hand.');
    res.json(outcome.request);
  });

  app.post(
    '/internal/erasure-requests',
    noStore,
    deps.auth.requireService('customers.erase'),
    async (req: Request, res: Response) => {
      const parsed = erasureInput.safeParse(req.body);
      if (!parsed.success) return refuse(res, 400, 'validation_error', 'user_id is required.');
      res.json(await deps.requests.openErasure(parsed.data.user_id));
    },
  );
}
