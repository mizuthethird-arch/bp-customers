import { randomUUID } from 'node:crypto';
import { createOutbox, withTransaction, type DbPool } from '@barpraza/service-kit';
import {
  insertConsent,
  latestConsents,
  readConsent,
  type Consent,
  type ConsentKind,
} from '../infrastructure/consents.repository.js';

export interface ConsentInput {
  kind: ConsentKind;
  granted: boolean;
  policy_version: string;
  source: string;
}

export interface ConsentsService {
  list(venueId: string, userId: string): Promise<Consent[]>;
  /** Appends a record and publishes consent.changed with the id of the account, the one the orders carry. Answers null for a withdrawn privacy consent, which only deleting the account does. */
  record(venueId: string, userId: string, input: ConsentInput): Promise<Consent | null>;
}

/** The dated consents of a customer account. Records are only added, never edited, and always carry the published policy version. */
export function createConsentsService(deps: { pool: DbPool; policyVersion: string }): ConsentsService {
  return {
    list: (venueId, userId) => latestConsents(deps.pool, venueId, userId),

    record(venueId, userId, input) {
      return withTransaction(deps.pool, async (tx) => {
        if (input.kind === 'privacy' && !input.granted) return null;
        const id = randomUUID();
        await insertConsent(tx, {
          id,
          venueId,
          userId,
          kind: input.kind,
          granted: input.granted,
          policyVersion: deps.policyVersion,
          source: input.source,
        });
        await createOutbox({ producer: 'customers', venueId }).enqueue(tx, 'consent.changed', {
          customer_id: userId,
          kind: input.kind,
          granted: input.granted,
        });
        return readConsent(tx, id);
      });
    },
  };
}
