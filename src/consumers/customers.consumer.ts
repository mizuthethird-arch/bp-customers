import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { Logger } from 'pino';
import type { CustomersService } from '../application/customers.service.js';

export const CUSTOMERS_QUEUE = 'customers.events';
export const CUSTOMERS_BINDINGS = ['order.created'];

/** Starts the order.created consumer on customers.events with inbox deduplication. */
export async function startCustomersConsumer(options: {
  broker: Broker;
  pool: DbPool;
  logger: Logger;
  customers: CustomersService;
}): Promise<Consumer> {
  return consume({
    broker: options.broker,
    pool: options.pool,
    queue: CUSTOMERS_QUEUE,
    bindings: CUSTOMERS_BINDINGS,
    handler: async (event, tx) => {
      if (event.type === 'order.created') await options.customers.recordOrder(tx, event);
    },
    onError: (error) => {
      options.logger.error(
        { errorName: error instanceof Error ? error.name : 'UnknownError' },
        'customers consumer error',
      );
    },
  });
}
