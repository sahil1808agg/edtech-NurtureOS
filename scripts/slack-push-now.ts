/**
 * Sends the Slack morning card now, the same run the worker schedules at
 * SLACK_DAILY_PUSH_CRON (docs/specs/11-slack-channel.md §6) — for testing.
 * Every linked parent with the card turned on gets it, so run it against a
 * dev database.
 *
 *   npx tsx scripts/slack-push-now.ts
 */
import '../src/test/load-env.js';
import { runSlackDailyPush } from '../src/server/queue/jobs/slack-daily-push.js';

const { sent, failed } = await runSlackDailyPush();
console.log(`Slack morning card: ${sent} sent, ${failed} failed.`);
