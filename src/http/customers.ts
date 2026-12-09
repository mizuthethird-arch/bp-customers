import type { createAuth, StaffIdentity } from '@barpraza/service-kit';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { InvalidCursorError, type CustomersService } from '../application/customers.service.js';

const listQuery = z.strictObject({
  kind: z.enum(['account', 'guest']).optional(),
  q: z.string().trim().min(1).max(80).optional(),
  cursor: z.string().min(1).max(200).optional(),
});

function refuse(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function venueOf(res: Response): string {
  return (res.locals.staff as StaffIdentity).venueId;
}

/** Registers the staff customer list and detail, both behind customers.view and never cached. */
export function registerCustomerRoutes(
  app: Express,
  deps: { service: CustomersService; auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'> },
): void {
  const viewer = deps.auth.requireStaff('customers.view');
  const noStore = (_req: Request, res: Response, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };

  app.get('/api/v1/customers', noStore, viewer, async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) return refuse(res, 400, 'validation_error', 'Invalid customer search.');
    try {
      res.json(await deps.service.list({ ...parsed.data, venueId: venueOf(res) }));
    } catch (error) {
      if (!(error instanceof InvalidCursorError)) throw error;
      refuse(res, 400, 'validation_error', 'Invalid cursor.');
    }
  });

  app.get('/api/v1/customers/:id', noStore, viewer, async (req, res) => {
    const customer = await deps.service.detail(venueOf(res), String(req.params['id']).slice(0, 36));
    if (!customer) return refuse(res, 404, 'not_found', 'Customer not found.');
    res.json(customer);
  });
}
