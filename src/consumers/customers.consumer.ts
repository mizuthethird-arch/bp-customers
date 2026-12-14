import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { Logger } from 'pino';
import type { CustomersService } from '../application/customers.service.js';
import type { DataRequestsService } from '../application/data-requests.service.js';

export const CUSTOMERS_QUEUE = 'customers.events';
export const CUSTOMERS_BINDINGS = ['order.created', 'erasure.done'];

/** Starts the consumer of customers.events with inbox deduplication: orders placed and the answers of erasures. */
export async function startCustomersConsumer(options: {
  broker: Broker;
  pool: DbPool;
  logger: Logger;
  customers: CustomersService;
  dataRequests: Pick<DataRequestsService, 'recordReply'>;
}): Promise<Consumer> {
  return consume({
    broker: options.broker,
    pool: options.pool,
    queue: CUSTOMERS_QUEUE,
    bindings: CUSTOMERS_BINDINGS,
    handler: async (event, tx) => {
      if (event.type === 'order.created') await options.customers.recordOrder(tx, event);
      if (event.type === 'erasure.done')
        await options.dataRequests.recordReply(tx, event.data.request_id, event.data.service);
    },
    onError: (error) => {
      options.logger.error(
        { errorName: error instanceof Error ? error.name : 'UnknownError' },
        'customers consumer error',
      );
    },
  });
}
