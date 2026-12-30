import { serviceClient } from '../../../lib/db/clients.js';
import { getLinkBySlackUser, getSlackLinkForProfile, insertSlackLink, type ChannelLink } from '../../db/channel-links.js';
import { usersInfo } from './client.js';

/**
 * A parent's NurtureOS account, found or made from their Slack identity
 * (docs/specs/12-slack-first.md §1). Slack confirms a member's email, which is
 * the same proof a magic link gives — so a Slack user whose email already has
 * a web account is linked to it, and anyone else gets a new account. Parents
 * never need the website to start.
 */

export type SlackAccount =
  /** Already linked before this message. */
  | { kind: 'existing'; link: ChannelLink }
  /** A new account, made just now. `name` is the parent's Slack name, for the greeting. */
  | { kind: 'created'; link: ChannelLink; name: string | null }
  /** Linked just now to an account the parent made on the web. */
  | { kind: 'linked'; link: ChannelLink }
  | { kind: 'refused'; reason: 'ops' | 'other_slack' | 'bot' };

export interface SlackIdentity {
  teamId: string;
  userId: string;
  dmChannelId: string;
}

interface ProfileRow {
  id: string;
  family_id: string;
  is_ops: boolean;
}

/** For a Slack profile with no email: unique per Slack user, and `.invalid` can never receive mail. */
export function placeholderEmail(teamId: string, userId: string): string {
  return `slack-${teamId}-${userId}@users.nurtureos.invalid`.toLowerCase();
}

async function authUserIdByEmail(email: string): Promise<string | null> {
  const { data, error } = await serviceClient().rpc('auth_user_id_by_email', { p_email: email });
  if (error) throw new Error(`looking up account for ${email}: ${error.message}`);
  return (data as string | null) ?? null;
}

async function getProfile(id: string): Promise<ProfileRow | null> {
  const { data, error } = await serviceClient().from('profiles').select('id, family_id, is_ops').eq('id', id).maybeSingle();
  if (error) throw new Error(`reading profile ${id}: ${error.message}`);
  return data as ProfileRow | null;
}

/**
 * The auth user for this email, created (already confirmed) if there is none.
 * `fromSlack`: the account was made from Slack — now, or by an earlier event
 * for this parent — rather than signed up for on the web.
 */
async function ensureAuthUser(email: string, name: string | null, identity: SlackIdentity): Promise<{ id: string; fromSlack: boolean }> {
  const admin = serviceClient();
  const found = await authUserIdByEmail(email);
  if (found) {
    const { data, error } = await admin.auth.admin.getUserById(found);
    if (error || !data.user) throw new Error(`reading account ${found}: ${error?.message}`);
    return { id: found, fromSlack: data.user.user_metadata?.source === 'slack' };
  }

  const { data, error } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: name, source: 'slack', slack_team_id: identity.teamId, slack_user_id: identity.userId },
  });
  if (data?.user) return { id: data.user.id, fromSlack: true };

  // Most likely another event for the same parent created it first.
  const raced = await authUserIdByEmail(email);
  if (raced) return { id: raced, fromSlack: true };
  throw new Error(`creating account for Slack user ${identity.userId}: ${error?.message}`);
}

/** The profile (and family) for an auth user — made with create_family_account if missing. */
async function ensureProfile(authUserId: string, name: string | null, fromSlack: boolean): Promise<ProfileRow> {
  const admin = serviceClient();
  const existing = await getProfile(authUserId);
  if (existing) return existing;

  const { error } = await admin.rpc('create_family_account', { p_user_id: authUserId, p_full_name: name });
  // 23505: another event for this parent made it first — fine.
  if (error && error.code !== '23505') throw new Error(`creating family for ${authUserId}: ${error.message}`);

  if (fromSlack) {
    const { error: sourceError } = await admin.from('profiles').update({ source: 'slack' }).eq('id', authUserId);
    if (sourceError) console.error(`[slack/account] marking profile ${authUserId} as from Slack failed:`, sourceError.message);
  }

  const profile = await getProfile(authUserId);
  if (!profile) throw new Error(`profile for ${authUserId} missing after create_family_account`);
  return profile;
}

export async function ensureSlackAccount(identity: SlackIdentity): Promise<SlackAccount> {
  const existing = await getLinkBySlackUser(identity.teamId, identity.userId);
  if (existing) return { kind: 'existing', link: existing };

  const user = await usersInfo(identity.userId);
  if (user.isBot) return { kind: 'refused', reason: 'bot' };

  const email = user.email ?? placeholderEmail(identity.teamId, identity.userId);
  const authUser = await ensureAuthUser(email, user.name, identity);
  const profile = await ensureProfile(authUser.id, user.name, authUser.fromSlack);

  if (!authUser.fromSlack) {
    // Staff accounts are linked by hand, never from a matching email.
    if (profile.is_ops) return { kind: 'refused', reason: 'ops' };
    const otherSlack = await getSlackLinkForProfile(profile.id);
    if (otherSlack && otherSlack.externalUserId !== identity.userId) return { kind: 'refused', reason: 'other_slack' };
  }

  const link = await insertSlackLink({ profileId: profile.id, familyId: profile.family_id, ...identity });
  if (!link) {
    // Another event for this parent (opening the bot while sending a DM) linked
    // it first, and that one sends the greeting.
    const raced = await getLinkBySlackUser(identity.teamId, identity.userId);
    if (!raced) throw new Error(`Slack user ${identity.userId}: could not create or find a link`);
    return { kind: 'existing', link: raced };
  }

  return authUser.fromSlack ? { kind: 'created', link, name: user.name } : { kind: 'linked', link };
}
