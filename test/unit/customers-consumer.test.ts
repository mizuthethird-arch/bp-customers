import { describe, expect, it, vi } from 'vitest';

interface Captured {
  handler: (event: { type: string }, tx: unknown) => Promise<void>;
  onError: (error: unknown) => void;
}

let captured: Captured | undefined;

vi.mock('@barpraza/service-kit', () => ({
  consume: (options: Captured) => {
    captured = options;
    return Promise.resolve({ stop: () => Promise.resolve() });
  },
}));

const { startCustomersConsumer } = await import('../../src/consumers/customers.consumer.js');

async function start() {
  const recordOrder = vi.fn();
  const error = vi.fn();
  await startCustomersConsumer({
    broker: {} as never,
    pool: {} as never,
    logger: { error } as never,
    customers: { recordOrder } as never,
  });
  if (!captured) throw new Error('consume was not called');
  return { recordOrder, error, options: captured };
}

describe('startCustomersConsumer', () => {
  it('ignores events other than order.created', async () => {
    const { recordOrder, options } = await start();
    await options.handler({ type: 'order.ready' }, {});
    expect(recordOrder).not.toHaveBeenCalled();
  });

  it('logs only the error name, never the message', async () => {
    const { error, options } = await start();
    options.onError(new TypeError('phone 600111222'));
    options.onError('plain');
    expect(error).toHaveBeenNthCalledWith(1, { errorName: 'TypeError' }, 'customers consumer error');
    expect(error).toHaveBeenNthCalledWith(2, { errorName: 'UnknownError' }, 'customers consumer error');
    expect(JSON.stringify(error.mock.calls)).not.toContain('600111222');
  });
});
