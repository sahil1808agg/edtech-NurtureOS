import { serviceClient } from '../../lib/db/clients.js';

/** The family's standing constraints, as the goals and cycle prompts get them. */
export interface FamilyConstraints {
  weeklyMinutes: number;
  hasDevice: boolean;
  languages: string[];
  otherConstraints: string | null;
}

/** A library resource an activity can point to (resourceCandidates). */
export interface Resource {
  id: string;
  title: string;
  skillIds: string[];
  ageMinMonths: number;
  ageMaxMonths: number;
}

export interface ChildRow {
  id: string;
  familyId: string;
  dob: string;
  firstName: string;
  grade: string | null;
  board: string | null;
  /**
   * For the planning agent's find_nearby_resources tool
   * (docs/specs/08-orchestrator-chat.md). lat/lng come from the autocomplete
   * pin and are preferred; city/pincode are the legacy text fallback. All
   * may be unset.
   */
  lat: number | null;
  lng: number | null;
  city: string | null;
  pincode: string | null;
}

export async function getChild(childId: string): Promise<ChildRow> {
  const { data, error } = await serviceClient().from('children').select('id, family_id, dob, first_name, grade, board, lat, lng, city, pincode').eq('id', childId).single();
  if (error || !data) throw new Error(`child ${childId} not found: ${error?.message ?? 'no row'}`);
  return {
    id: data.id,
    familyId: data.family_id,
    dob: data.dob,
    firstName: data.first_name,
    grade: data.grade ?? null,
    board: data.board ?? null,
    lat: data.lat ?? null,
    lng: data.lng ?? null,
    city: data.city ?? null,
    pincode: data.pincode ?? null,
  };
}

export function ageMonthsFromDob(dob: string): number {
  const birth = new Date(dob);
  const now = new Date();
  return (now.getFullYear() - birth.getFullYear()) * 12 + (now.getMonth() - birth.getMonth());
}

// family_constraints has no hasDevice/languages columns yet — MVP default until
// that capture flow exists. weeklyMinutes is real, from the DB. interests is
// how a preference the parent states in chat (via update_family_interests,
// see dispatch.ts) survives into every future plan regeneration, not just
// the one right after they said it — folded into otherConstraints here so
// the plan prompt sees it the same way it'd see any other family constraint.
export async function getFamilyConstraints(familyId: string): Promise<FamilyConstraints> {
  const { data } = await serviceClient()
    .from('family_constraints')
    .select('weekly_minutes, materials, interests')
    .eq('family_id', familyId)
    .maybeSingle();

  const interests: string[] = Array.isArray(data?.interests) ? data.interests : [];
  const materials: string[] = Array.isArray(data?.materials) ? data.materials : [];

  return {
    weeklyMinutes: data?.weekly_minutes ?? 60,
    hasDevice: true,
    languages: ['English'],
    otherConstraints: buildOtherConstraints(interests, materials),
  };
}

/**
 * The weekly time the parent has actually set, or null — unlike
 * getFamilyConstraints(), which falls back to 60 for the old plan flow.
 * Weekly capacity (goals/capacity.ts) needs to know "not set" so it can use
 * the age-based estimate instead (migration 0022).
 */
export async function getParentWeeklyMinutes(familyId: string): Promise<number | null> {
  const { data, error } = await serviceClient()
    .from('family_constraints')
    .select('weekly_minutes')
    .eq('family_id', familyId)
    .maybeSingle();

  if (error) throw new Error(`fetching weekly minutes for family ${familyId}: ${error.message}`);
  return data?.weekly_minutes ?? null;
}

/** Pure half of getFamilyConstraints(), exported so the goals eval phrases parent requests exactly as production does. */
export function buildOtherConstraints(interests: string[], materials: string[]): string | null {
  return [
    interests.length ? `The family has said they want: ${interests.join(', ')}.` : null,
    materials.length ? `Materials on hand: ${materials.join(', ')}.` : null,
  ]
    .filter(Boolean)
    .join(' ') || null;
}

/**
 * Replaces the family's standing interests outright, so getFamilyConstraints()
 * surfaces the result on every future plan regeneration — not just the one
 * immediately following. Takes the FULL consolidated list rather than
 * appending one — merging an overlapping new preference into the existing
 * ones (so "swimming in the society" + "swimming, tennis, gymnastics"
 * becomes one clean entry instead of two near-duplicates) is a language
 * task, so it's the model's job: it already sees the current list via
 * STANDING PREFERENCES in its own prompt before deciding what to send here.
 * This layer only guards against exact repeats within the list itself. See
 * dispatch.ts's update_family_interests tool.
 */
export async function setFamilyInterests(familyId: string, interests: string[]): Promise<string[]> {
  const seen = new Set<string>();
  const cleaned = interests
    .map(i => i.trim())
    .filter(i => {
      if (!i || seen.has(i.toLowerCase())) return false;
      seen.add(i.toLowerCase());
      return true;
    });

  // Upsert, not update: most families have no family_constraints row (only
  // the sign-up function creates one, and not every family came through it),
  // and an update on a missing row matches nothing and reports no error — so
  // preferences were silently dropped for them. Only interests is written;
  // the other columns keep their defaults (or existing values).
  const { error } = await serviceClient()
    .from('family_constraints')
    .upsert({ family_id: familyId, interests: cleaned, updated_at: new Date().toISOString() }, { onConflict: 'family_id' });
  if (error) throw new Error(`saving family interests for ${familyId}: ${error.message}`);
  return cleaned;
}

export interface TargetFinding {
  id: string;
  statement: string;
}

/**
 * Findings from the child's most recent PUBLISHED finding set, excluding
 * actively-contradicted claims.
 *
 * Published, not merely most recent: a draft has not been through review, and a
 * superseded one was replaced. Planning against either would justify an
 * activity with a claim the parent has never been shown and no reviewer ever
 * approved — and would leave "why this" pointing at a finding that does not
 * appear anywhere in the app.
 */
export async function getTargetFindings(childId: string): Promise<TargetFinding[]> {
  const { data: findingSet } = await serviceClient()
    .from('finding_sets')
    .select('id')
    .eq('child_id', childId)
    .eq('status', 'published')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!findingSet) return [];

  const { data: findings, error } = await serviceClient()
    .from('findings')
    .select('id, statement')
    .eq('finding_set_id', findingSet.id)
    .eq('excluded', false)
    .neq('corroboration_status', 'conflicting')
    .order('position');

  if (error) throw new Error(`fetching findings for finding_set ${findingSet.id}: ${error.message}`);

  // A finding the parent has told us is wrong must not drive an activity. They
  // know the child; planning against something they have explicitly rejected
  // would be both useless and a good way to lose their trust in the rest.
  const { data: rejected } = await serviceClient()
    .from('parent_finding_responses')
    .select('finding_id')
    .eq('response', 'doesnt_match')
    .in('finding_id', (findings ?? []).map(f => f.id));

  const rejectedIds = new Set((rejected ?? []).map(r => r.finding_id));

  return (findings ?? [])
    .filter(f => !rejectedIds.has(f.id))
    .map(f => ({ id: f.id, statement: f.statement }));
}

/** Empty until the resource library (PRD: "the moat") is actually curated. */
export async function getResourceCandidates(): Promise<Resource[]> {
  const { data } = await serviceClient()
    .from('resources')
    .select('id, title, skill_codes, age_min, age_max')
    .eq('is_active', true);

  return (data ?? []).map(r => ({
    id: r.id,
    title: r.title,
    skillIds: r.skill_codes,
    ageMinMonths: r.age_min,
    ageMaxMonths: r.age_max,
  }));
}

/** Title and link for each of these resources — what an activity's resourceId points the parent to. */
export async function getResourceLinks(ids: string[]): Promise<Map<string, { title: string; url: string }>> {
  if (!ids.length) return new Map();
  const { data, error } = await serviceClient().from('resources').select('id, title, url').in('id', ids);
  if (error) throw new Error(`reading resources: ${error.message}`);
  return new Map((data ?? []).map(r => [r.id as string, { title: r.title as string, url: r.url as string }]));
}

/**
 * Feeds the goals step's priorFailures — every activity the parent has ever
 * removed for this child, so a new goal's bank never hands one back (or a
 * lookalike of it; see prompts/goals.ts).
 */
export async function getRemovedActivities(childId: string): Promise<Array<{ title: string; reason: string; instructions: string }>> {
  const { data, error } = await serviceClient()
    .from('removed_activities')
    .select('title, instructions')
    .eq('child_id', childId)
    .order('created_at');

  if (error) throw new Error(`fetching removed activities for child ${childId}: ${error.message}`);
  return (data ?? []).map(a => ({ title: a.title, instructions: a.instructions, reason: 'the parent removed this activity' }));
}
