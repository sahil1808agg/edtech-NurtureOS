import { serviceClient } from '../../lib/db/clients.js';

/**
 * A parent's messaging identity — today a Slack user in our workspace — and
 * which child they're chatting about there (migration 0026,
 * docs/specs/11-slack-channel.md).
 */
export interface ChannelLink {
  id: string;
  profileId: string;
  familyId: string;
  channel: 'slack';
  externalTeamId: string;
  externalUserId: string;
  dmChannelId: string;
  activeChildId: string | null;
  dailyPushEnabled: boolean;
  linkedAt: string;
}

const COLUMNS = 'id, profile_id, family_id, channel, external_team_id, external_user_id, dm_channel_id, active_child_id, daily_push_enabled, linked_at';

interface ChannelLinkRowDb {
  id: string;
  profile_id: string;
  family_id: string;
  channel: 'slack';
  external_team_id: string;
  external_user_id: string;
  dm_channel_id: string;
  active_child_id: string | null;
  daily_push_enabled: boolean;
  linked_at: string;
}

function fromRow(row: ChannelLinkRowDb): ChannelLink {
  return {
    id: row.id,
    profileId: row.profile_id,
    familyId: row.family_id,
    channel: row.channel,
    externalTeamId: row.external_team_id,
    externalUserId: row.external_user_id,
    dmChannelId: row.dm_channel_id,
    activeChildId: row.active_child_id,
    dailyPushEnabled: row.daily_push_enabled,
    linkedAt: row.linked_at,
  };
}

export async function getLinkBySlackUser(teamId: string, userId: string): Promise<ChannelLink | null> {
  const { data, error } = await serviceClient()
    .from('channel_links')
    .select(COLUMNS)
    .eq('channel', 'slack')
    .eq('external_team_id', teamId)
    .eq('external_user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`reading Slack link for ${teamId}/${userId}: ${error.message}`);
  return data ? fromRow(data) : null;
}

export async function getSlackLinkForProfile(profileId: string): Promise<ChannelLink | null> {
  const { data, error } = await serviceClient()
    .from('channel_links')
    .select(COLUMNS)
    .eq('channel', 'slack')
    .eq('profile_id', profileId)
    .maybeSingle();
  if (error) throw new Error(`reading Slack link for profile ${profileId}: ${error.message}`);
  return data ? fromRow(data) : null;
}

/** The family's Slack links — where a job's result for one of its children is delivered. */
export async function getSlackLinksForFamily(familyId: string): Promise<ChannelLink[]> {
  const { data, error } = await serviceClient().from('channel_links').select(COLUMNS).eq('channel', 'slack').eq('family_id', familyId);
  if (error) throw new Error(`reading Slack links for family ${familyId}: ${error.message}`);
  return (data ?? []).map(fromRow);
}

/**
 * Links a Slack user to a parent. A parent has one Slack identity: linking a
 * new one replaces the old (unique channel+profile), and a Slack user already
 * linked to someone else is refused by the caller first.
 */
export async function createSlackLink(input: {
  profileId: string;
  familyId: string;
  teamId: string;
  userId: string;
  dmChannelId: string;
  activeChildId: string | null;
}): Promise<ChannelLink> {
  const admin = serviceClient();
  const { error: deleteError } = await admin.from('channel_links').delete().eq('channel', 'slack').eq('profile_id', input.profileId);
  if (deleteError) throw new Error(`replacing Slack link for profile ${input.profileId}: ${deleteError.message}`);

  const { data, error } = await admin
    .from('channel_links')
    .insert({
      profile_id: input.profileId,
      family_id: input.familyId,
      channel: 'slack',
      external_team_id: input.teamId,
      external_user_id: input.userId,
      dm_channel_id: input.dmChannelId,
      active_child_id: input.activeChildId,
    })
    .select(COLUMNS)
    .single();
  if (error || !data) throw new Error(`linking Slack user ${input.userId}: ${error?.message}`);
  return fromRow(data);
}

/**
 * Links a Slack user to a parent without replacing anything — for accounts
 * made from Slack (docs/specs/12-slack-first.md §1). Null when a link for this
 * Slack user or this profile already exists, e.g. two events racing to create it.
 */
export async function insertSlackLink(input: {
  profileId: string;
  familyId: string;
  teamId: string;
  userId: string;
  dmChannelId: string;
}): Promise<ChannelLink | null> {
  const { data, error } = await serviceClient()
    .from('channel_links')
    .insert({
      profile_id: input.profileId,
      family_id: input.familyId,
      channel: 'slack',
      external_team_id: input.teamId,
      external_user_id: input.userId,
      dm_channel_id: input.dmChannelId,
    })
    .select(COLUMNS)
    .single();
  if (error?.code === '23505') return null;
  if (error || !data) throw new Error(`linking Slack user ${input.userId}: ${error?.message}`);
  return fromRow(data);
}

export async function setActiveChild(linkId: string, childId: string | null): Promise<void> {
  const { error } = await serviceClient().from('channel_links').update({ active_child_id: childId }).eq('id', linkId);
  if (error) throw new Error(`setting active child on link ${linkId}: ${error.message}`);
}

export async function setDailyPush(linkId: string, enabled: boolean): Promise<void> {
  const { error } = await serviceClient().from('channel_links').update({ daily_push_enabled: enabled }).eq('id', linkId);
  if (error) throw new Error(`setting daily push on link ${linkId}: ${error.message}`);
}

export async function deleteLink(linkId: string): Promise<void> {
  const { error } = await serviceClient().from('channel_links').delete().eq('id', linkId);
  if (error) throw new Error(`deleting link ${linkId}: ${error.message}`);
}

export async function listPushableSlackLinks(): Promise<ChannelLink[]> {
  const { data, error } = await serviceClient().from('channel_links').select(COLUMNS).eq('channel', 'slack').eq('daily_push_enabled', true);
  if (error) throw new Error(`listing pushable Slack links: ${error.message}`);
  return (data ?? []).map(fromRow);
}

/**
 * Records a Slack event id; false if it was already seen. Slack retries any
 * event it didn't see acknowledged within 3s, and each retry carries the same
 * event_id (channel_events, migration 0026).
 */
export async function markEventSeen(eventId: string): Promise<boolean> {
  const { error } = await serviceClient().from('channel_events').insert({ event_id: eventId });
  if (!error) return true;
  if (error.code === '23505') return false;
  throw new Error(`recording Slack event ${eventId}: ${error.message}`);
}

export interface FamilyChild {
  id: string;
  firstName: string;
}

export async function listFamilyChildren(familyId: string): Promise<FamilyChild[]> {
  const { data, error } = await serviceClient().from('children').select('id, first_name').eq('family_id', familyId).order('created_at');
  if (error) throw new Error(`listing children for family ${familyId}: ${error.message}`);
  return (data ?? []).map(r => ({ id: r.id as string, firstName: r.first_name as string }));
}
