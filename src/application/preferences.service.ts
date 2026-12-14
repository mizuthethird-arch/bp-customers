import { withTransaction, type DbPool } from '@barpraza/service-kit';
import {
  DEFAULT_PREFERENCES,
  readPreferences,
  savePreferences,
  type Preferences,
} from '../infrastructure/preferences.repository.js';

/** The fields to change; a field left out stays as it is. */
export type PreferencesChange = { [Field in keyof Preferences]?: Preferences[Field] | undefined };

export interface PreferencesService {
  read(venueId: string, userId: string): Promise<Preferences>;
  /** Changes only the fields given and answers the preferences after the change. */
  change(venueId: string, userId: string, changes: PreferencesChange): Promise<Preferences>;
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
        const next: Preferences = {
          notify_ready: changes.notify_ready ?? current.notify_ready,
          preferred_payment: changes.preferred_payment ?? current.preferred_payment,
          language: changes.language ?? current.language,
          allergen_filter: changes.allergen_filter ?? current.allergen_filter,
        };
        await savePreferences(tx, venueId, userId, next);
        return next;
      });
    },
  };
}
