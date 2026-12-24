import type { DbPool } from '@barpraza/service-kit';
import type { ResultSetHeader } from 'mysql2';

/** Deletes the records of guests, who have no account, when their last order is older than the months. */
export async function forgetOldGuests(pool: DbPool, months: number, now = new Date()): Promise<{ guests: number }> {
  const [result] = await pool.query<ResultSetHeader>(
    'DELETE FROM customers WHERE user_id IS NULL AND last_order_at < DATE_SUB(?, INTERVAL ? MONTH)',
    [now, months],
  );
  return { guests: result.affectedRows };
}
