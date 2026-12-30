import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChannelLink } from '../../db/channel-links.js';
import type { SlackUser } from './client.js';

/**
 * ensureSlackAccount against a fake Supabase and Slack — which branch each
 * kind of parent takes (docs/specs/12-slack-first.md §1).
 */

interface FakeState {
  slackUser: SlackUser;
  /** email → auth user */
  authUsers: Map<string, { id: string; source?: string }>;
  /** auth user id → profile */
  profiles: Map<string, { id: string; family_id: string; is_ops: boolean; source?: string }>;
  link: ChannelLink | null;
  linkForProfile: ChannelLink | null;
  /** insertSlackLink returns null (another event linked first) and this link appears. */
  insertRaces: ChannelLink | null;
  created: Array<{ email: string }>;
}

let state: FakeState;

function makeLink(over: Partial<ChannelLink> = {}): ChannelLink {
  return {
    id: 'link-1', profileId: 'u-1', familyId: 'f-1', channel: 'slack', externalTeamId: 'T1', externalUserId: 'U1',
    dmChannelId: 'D1', activeChildId: null, dailyPushEnabled: true, linkedAt: '2026-12-30T00:00:00Z', ...over,
  };
}

vi.mock('./client.js', () => ({ usersInfo: vi.fn(async () => state.slackUser) }));

vi.mock('../../db/channel-links.js', () => ({
  getLinkBySlackUser: vi.fn(async () => state.link),
  getSlackLinkForProfile: vi.fn(async () => state.linkForProfile),
  insertSlackLink: vi.fn(async (input: { profileId: string; familyId: string; teamId: string; userId: string; dmChannelId: string }) => {
    if (state.insertRaces) {
      state.link = state.insertRaces;
      return null;
    }
    state.link = makeLink({ profileId: input.profileId, familyId: input.familyId, externalUserId: input.userId, dmChannelId: input.dmChannelId });
    return state.link;
  }),
}));

vi.mock('../../../lib/db/clients.js', () => {
  const idFor = (email: string) => `u-${email}`;
  const client = {
    rpc: async (fn: string, args: Record<string, string>) => {
      if (fn === 'auth_user_id_by_email') return { data: state.authUsers.get(args.p_email)?.id ?? null, error: null };
      if (fn === 'create_family_account') {
        state.profiles.set(args.p_user_id, { id: args.p_user_id, family_id: `f-${args.p_user_id}`, is_ops: false });
        return { data: `f-${args.p_user_id}`, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    from: (_table: string) => ({
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: state.profiles.get(id) ?? null, error: null }) }) }),
      update: (patch: { source: string }) => ({
        eq: async (_c: string, id: string) => {
          const p = state.profiles.get(id);
          if (p) p.source = patch.source;
          return { error: null };
        },
      }),
    }),
    auth: {
      admin: {
        getUserById: async (id: string) => {
          const entry = [...state.authUsers.values()].find(u => u.id === id);
          return { data: { user: entry ? { id, user_metadata: entry.source ? { source: entry.source } : {} } : null }, error: null };
        },
        createUser: async ({ email }: { email: string }) => {
          state.created.push({ email });
          const user = { id: idFor(email), source: 'slack' };
          state.authUsers.set(email, user);
          return { data: { user: { id: user.id } }, error: null };
        },
      },
    },
  };
  return { serviceClient: () => client };
});

const { ensureSlackAccount, placeholderEmail } = await import('./account.js');

const identity = { teamId: 'T1', userId: 'U1', dmChannelId: 'D1' };

beforeEach(() => {
  state = {
    slackUser: { id: 'U1', name: 'Priya Sharma', email: 'priya@example.com', isBot: false },
    authUsers: new Map(),
    profiles: new Map(),
    link: null,
    linkForProfile: null,
    insertRaces: null,
    created: [],
  };
});

describe('ensureSlackAccount', () => {
  it('returns an existing link without asking Slack', async () => {
    state.link = makeLink();
    const result = await ensureSlackAccount(identity);
    expect(result.kind).toBe('existing');
    expect(state.created).toHaveLength(0);
  });

  it('creates a confirmed account, family and link for a new parent', async () => {
    const result = await ensureSlackAccount(identity);
    expect(result).toMatchObject({ kind: 'created', name: 'Priya Sharma' });
    expect(state.created).toEqual([{ email: 'priya@example.com' }]);
    const profile = state.profiles.get('u-priya@example.com');
    expect(profile?.source).toBe('slack');
    expect(result.kind !== 'refused' && result.link.profileId).toBe('u-priya@example.com');
  });

  it('links to a web account with the same email instead of making another', async () => {
    state.authUsers.set('priya@example.com', { id: 'web-1' });
    state.profiles.set('web-1', { id: 'web-1', family_id: 'f-web', is_ops: false });
    const result = await ensureSlackAccount(identity);
    expect(result.kind).toBe('linked');
    expect(result.kind !== 'refused' && result.link.familyId).toBe('f-web');
    expect(state.created).toHaveLength(0);
  });

  it('never links a staff account by email', async () => {
    state.authUsers.set('priya@example.com', { id: 'ops-1' });
    state.profiles.set('ops-1', { id: 'ops-1', family_id: 'f-ops', is_ops: true });
    expect(await ensureSlackAccount(identity)).toEqual({ kind: 'refused', reason: 'ops' });
  });

  it('refuses when the web account is already linked to another Slack user', async () => {
    state.authUsers.set('priya@example.com', { id: 'web-1' });
    state.profiles.set('web-1', { id: 'web-1', family_id: 'f-web', is_ops: false });
    state.linkForProfile = makeLink({ externalUserId: 'U-OTHER' });
    expect(await ensureSlackAccount(identity)).toEqual({ kind: 'refused', reason: 'other_slack' });
  });

  it('uses a placeholder email when Slack hides the address', async () => {
    state.slackUser = { ...state.slackUser, email: null };
    const result = await ensureSlackAccount(identity);
    expect(result.kind).toBe('created');
    expect(state.created).toEqual([{ email: placeholderEmail('T1', 'U1') }]);
    expect(placeholderEmail('T1', 'U1')).toBe('slack-t1-u1@users.nurtureos.invalid');
  });

  it('a second event for a parent already being set up neither greets nor duplicates', async () => {
    // The first event made the account and is about to link it.
    state.authUsers.set('priya@example.com', { id: 'u-1', source: 'slack' });
    state.profiles.set('u-1', { id: 'u-1', family_id: 'f-1', is_ops: false, source: 'slack' });
    state.insertRaces = makeLink();
    const result = await ensureSlackAccount(identity);
    expect(result.kind).toBe('existing');
    expect(state.created).toHaveLength(0);
  });

  it('ignores bots', async () => {
    state.slackUser = { ...state.slackUser, isBot: true };
    expect(await ensureSlackAccount(identity)).toEqual({ kind: 'refused', reason: 'bot' });
  });
});
