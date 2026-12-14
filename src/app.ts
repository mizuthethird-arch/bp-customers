import { createService, pingBroker, pingDb, type Broker, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { ConsentsService } from './application/consents.service.js';
import type { CustomersService } from './application/customers.service.js';
import type { DataRequestsService } from './application/data-requests.service.js';
import type { PreferencesService } from './application/preferences.service.js';
import type { CsrfOptions } from './http/csrf.js';
import { registerCustomerRoutes } from './http/customers.js';
import { registerDataRequestRoutes } from './http/data-requests.js';
import { registerMeRoutes } from './http/me.js';

export interface AppDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  customers: CustomersService;
  dataRequests: DataRequestsService;
  preferences: PreferencesService;
  consents: ConsentsService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireCustomer' | 'requireService'>;
  csrf: CsrfOptions;
  venueId: string;
}

/** Builds bp-customers: the health routes of service-kit, the staff customer list and the preferences and consents of a customer. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerCustomerRoutes(app, { service: deps.customers, auth: deps.auth });
      registerMeRoutes(app, deps);
      registerDataRequestRoutes(app, { requests: deps.dataRequests, auth: deps.auth, csrf: deps.csrf });
    },
  });
}
