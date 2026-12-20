import type { PgBoss } from 'pg-boss';
import { serviceClient } from '../../../lib/db/clients.js';
import { listPushableSlackLinks, listFamilyChildren, type ChannelLink, type FamilyChild } from '../../db/channel-links.js';
import { getFindingsForChat } from '../../db/findings.js';
import { slackConfigured, postMessage } from '../../channels/slack/client.js';
import { todaysActivities } from '../../channels/slack/today.js';
import { todayCard, plainMessage, nextStepButtons } from '../../channels/slack/format.js';
import { chatNextStep, nextStepPrompt } from '../../../lib/chat-next-step.js';
import { loadChildJourney } from '../../../app/children/[id]/journey.js';

export const QUEUE = 'slack.daily-push';

/**
 * No retries: a run that fails part-way would resend the cards it already
 * sent. Each child is tried on its own instead (below), and tomorrow's run
 * supersedes today's anyway.
 */
export async function createSlackDailyPushQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(QUEUE, { retryLimit: 0, expireInSeconds: 900 });
}

/** The nudge for a child with nothing scheduled goes out on Mondays only (in India, where the push is scheduled) — weekly, not daily. */
function isNudgeDay(now: Date): boolean {
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'Asia/Kolkata' }).format(now) === 'Mon';
}

/**
 * The morning card (docs/specs/11-slack-channel.md §6): every parent linked on
 * Slack with the card turned on gets today's activities for each of their
 * children, with Done / Not today buttons. Unlike the email digest this covers
 * children on goals too — the buttons go through the interactions route,
 * which handles both kinds of activity.
 */
export async function registerSlackDailyPushWorker(boss: PgBoss): Promise<void> {
  await boss.work(QUEUE, { localConcurrency: 1 }, async () => {
    await runSlackDailyPush();
  });
}

export async function runSlackDailyPush(now = new Date()): Promise<{ sent: number; failed: number }> {
  if (!slackConfigured()) {
    console.warn('[slack-daily-push] Slack is not configured — skipping');
    return { sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;
  const links = await listPushableSlackLinks();
  for (const link of links) {
    const children = await listFamilyChildren(link.familyId);
    for (const child of children) {
      try {
        if (await pushForChild(link, child, now)) sent += 1;
      } catch (err) {
        // One family's failure must not stop the rest of the run.
        failed += 1;
        console.error(`[slack-daily-push] failed for child ${child.id}:`, err);
      }
    }
  }
  return { sent, failed };
}

async function pushForChild(link: ChannelLink, child: FamilyChild, now: Date): Promise<boolean> {
  const activities = await todaysActivities(child.id);
  if (activities.length > 0) {
    await postMessage(link.dmChannelId, todayCard({ childId: child.id, firstName: child.firstName, activities, appUrl: process.env.APP_URL }));
    return true;
  }

  // Nothing today: a running plan's rest day stays quiet; a child without a
  // plan yet gets the next step, once a week.
  if (!isNudgeDay(now)) return false;
  const [journey, findings] = await Promise.all([loadChildJourney(serviceClient(), child.id, link.familyId), getFindingsForChat(child.id)]);
  const step = chatNextStep({
    hasGoals: journey.hasGoals,
    hasReportFindings: findings.length > 0,
    reportInProgress: journey.reportInProgress,
    hasActivePlan: journey.hasActiveCycles || journey.planReady,
  });
  if (step === 'plan_ready' || step === 'report_in_progress') return false;

  const prompt = nextStepPrompt(step, child.firstName);
  const buttons = nextStepButtons(step, child.id, child.firstName);
  await postMessage(link.dmChannelId, plainMessage(`Good morning! ${prompt.intro}`, buttons.length ? [{ type: 'actions', elements: buttons }] : []));
  return true;
}
