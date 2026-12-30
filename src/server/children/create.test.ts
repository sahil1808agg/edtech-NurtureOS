import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validateNewChild, createChildWithConsent, type NewChildInput } from './create.js';

/**
 * Adding a child with consent (docs/specs/12-slack-first.md §3): the form
 * rules, the rollback when consent fails, and a double submit.
 */

interface FakeDb {
  recent: { id: string } | null;
  consentError: string | null;
  inserted: Array<Record<string, unknown>>;
  deleted: string[];
}

let db: FakeDb;

vi.mock('../../lib/db/clients.js', () => {
  // The "same child just now" lookup: every filter returns the same builder.
  const recentQuery = () => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'gte', 'limit']) q[m] = () => q;
    q.maybeSingle = async () => ({ data: db.recent, error: null });
    return q;
  };
  return {
    serviceClient: () => ({
      from: () => ({
        ...recentQuery(),
        insert: (row: Record<string, unknown>) => {
          db.inserted.push(row);
          return { select: () => ({ single: async () => ({ data: { id: 'child-new' }, error: null }) }) };
        },
        delete: () => ({
          eq: async (_c: string, id: string) => {
            db.deleted.push(id);
            return { error: null };
          },
        }),
      }),
      rpc: async () => ({ error: db.consentError ? { message: db.consentError } : null }),
    }),
  };
});

function input(over: Partial<NewChildInput> = {}): NewChildInput {
  return { firstName: 'Aarav', dob: '2018-04-02', grade: 'Class 3', board: 'CBSE', address: null, lat: null, lng: null, placeId: null, consent: true, ...over };
}

const by = { familyId: 'f-1', profileId: 'u-1', method: 'parent_slack_form' as const };

beforeEach(() => {
  db = { recent: null, consentError: null, inserted: [], deleted: [] };
});

describe('validateNewChild', () => {
  const today = new Date('2026-12-30T00:00:00Z');

  it('accepts a complete form', () => {
    expect(validateNewChild(input(), today)).toBeNull();
  });

  it('names the field that is wrong', () => {
    expect(validateNewChild(input({ firstName: '' }), today)?.field).toBe('firstName');
    expect(validateNewChild(input({ dob: '' }), today)?.field).toBe('dob');
    expect(validateNewChild(input({ dob: '2027-01-05' }), today)).toEqual({ field: 'dob', message: 'That date of birth is in the future.' });
    expect(validateNewChild(input({ grade: '' }), today)?.field).toBe('grade');
    expect(validateNewChild(input({ consent: false }), today)?.field).toBe('consent');
    expect(validateNewChild(input({ board: 'OXFORD' as never }), today)?.field).toBe('board');
    expect(validateNewChild(input({ address: 'Indiranagar', lat: null }), today)?.field).toBe('area');
  });
});

describe('createChildWithConsent', () => {
  it('saves the child and returns its id', async () => {
    const result = await createChildWithConsent(input(), by);
    expect(result).toEqual({ ok: true, childId: 'child-new', repeated: false });
    expect(db.inserted[0]).toMatchObject({ family_id: 'f-1', first_name: 'Aarav', grade: 'Class 3' });
  });

  it('saves nothing without consent', async () => {
    const result = await createChildWithConsent(input({ consent: false }), by);
    expect(result).toMatchObject({ ok: false, status: 400, field: 'consent' });
    expect(db.inserted).toHaveLength(0);
  });

  it('deletes the child again when consent cannot be recorded', async () => {
    db.consentError = 'boom';
    const result = await createChildWithConsent(input(), by);
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(db.deleted).toEqual(['child-new']);
  });

  it('returns the child just added for a second submit of the same form', async () => {
    db.recent = { id: 'child-earlier' };
    const result = await createChildWithConsent(input(), by);
    expect(result).toEqual({ ok: true, childId: 'child-earlier', repeated: true });
    expect(db.inserted).toHaveLength(0);
  });
});
