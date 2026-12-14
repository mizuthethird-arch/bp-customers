import { withTransaction, type DbPool } from '@barpraza/service-kit';
import {
  DEFAULT_PREFERENCES,
  readPreferences,
  savePreferences,
  type Preferences,
} from '../infrastructure/preferences.repository.js';

export interface PreferencesService {
  read(venueId: string, userId: string): Promise<Preferences>;
  /** Changes only the fields given and answers the preferences after the change. */
  change(venueId: string, userId: string, changes: Partial<Preferences>): Promise<Preferences>;
}

/** The notification, payment, language and allergen choices of a customer account. */
export function createPreferencesService(deps: { pool: DbPool }): PreferencesService {
  return {
    async read(venueId, userId) {
      return (await readPreferences(deps.pool, venueId, userId)) ?? DEFAULT_PREFERENCES;
    },

    change(venueId, userId, changes) {
      return withTransaction(deps.pool, async (tx) => {
        const current = (await readPreferences(tx, venueId, userId, true)) ?? DEFAULT_PREFERENCES;
        const next = { ...current, ...changes };
        await savePreferences(tx, venueId, userId, next);
        return next;
      });
    },
  };
}
