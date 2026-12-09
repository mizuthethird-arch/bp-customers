import { createHmac } from 'node:crypto';

/** Keeps the digits of a phone and drops the Spanish +34 prefix, or null when it is not a phone. */
export function normalizePhone(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (digits.length < 9) return null;
  if (digits.length === 11 && digits.startsWith('34')) return digits.slice(2);
  return digits;
}

/** HMAC-SHA256 of the normalized phone with the service pepper, so the number is never stored. */
export function hashPhone(digits: string, pepper: string): string {
  return createHmac('sha256', pepper).update(digits).digest('hex');
}

export function maskPhone(last3: string | null): string | null {
  return last3 === null ? null : `··· ··· ${last3}`;
}

export function maskEmail(email: string | null): string | null {
  if (email === null) return null;
  const at = email.indexOf('@');
  if (at < 1) return '···';
  return `${email.charAt(0)}···${email.slice(at)}`;
}
