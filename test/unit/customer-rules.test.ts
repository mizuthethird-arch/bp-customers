import { describe, expect, it } from 'vitest';
import { hashPhone, maskEmail, maskPhone, normalizePhone } from '../../src/domain/customer.js';

const PEPPER = 'a-pepper-of-at-least-32-characters-long';

describe('normalizePhone', () => {
  it.each([
    ['600 111 222', '600111222'],
    ['+34 600 111 222', '600111222'],
    ['34600111222', '600111222'],
    ['+351 912 345 678', '351912345678'],
  ])('reads %s as %s', (raw, digits) => {
    expect(normalizePhone(raw)).toBe(digits);
  });

  it.each([[null], [undefined], [''], ['12'], ['abc']])('gives null for %j', (raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });
});

describe('hashPhone', () => {
  it('gives the same keyed hash for the same number written two ways', () => {
    const a = hashPhone(normalizePhone('+34 600 111 222') ?? '', PEPPER);
    const b = hashPhone(normalizePhone('600111222') ?? '', PEPPER);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes with the pepper', () => {
    expect(hashPhone('600111222', PEPPER)).not.toBe(hashPhone('600111222', `${PEPPER}x`));
  });
});

describe('masks', () => {
  it('shows only the last three digits of a phone', () => {
    expect(maskPhone('222')).toBe('··· ··· 222');
    expect(maskPhone(null)).toBeNull();
  });

  it('shows the first letter and the domain of an email', () => {
    expect(maskEmail('ana.perez@example.test')).toBe('a···@example.test');
    expect(maskEmail('x@y.es')).toBe('x···@y.es');
    expect(maskEmail(null)).toBeNull();
    expect(maskEmail('broken')).toBe('···');
  });
});
