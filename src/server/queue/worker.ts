import '../../test/load-env.js';
import { getBoss } from './boss.js';
import { createReportExtractQueue, registerReportExtractWorker } from './jobs/report-extract.js';
import { createReportNormaliseQueue, registerReportNormaliseWorker } from './jobs/report-normalise.js';
import { createReportAnalyseQueue, registerReportAnalyseWorker } from './jobs/report-analyse.js';
import { createGoalsGenerateQueue, registerGoalsGenerateWorker } from './jobs/goals-generate.js';
import { createCyclesStartQueue, registerCyclesStartWorker } from './jobs/cycles-start.js';
import { createCyclesEndQueue, registerCyclesEndWorker, QUEUE as CYCLES_END_QUEUE } from './jobs/cycles-end.js';
import { createGoalSuggestionsGenerateQueue, registerGoalSuggestionsGenerateWorker } from './jobs/goal-suggestions-generate.js';
import { createSlackDailyPushQueue, registerSlackDailyPushWorker, QUEUE as SLACK_DAILY_PUSH_QUEUE } from './jobs/slack-daily-push.js';

async function main() {
  const boss = await getBoss();

  await createReportExtractQueue(boss);
  await registerReportExtractWorker(boss);

  await createReportNormaliseQueue(boss);
  await registerReportNormaliseWorker(boss);

  await createReportAnalyseQueue(boss);
  await registerReportAnalyseWorker(boss);

  await createGoalsGenerateQueue(boss);
  await registerGoalsGenerateWorker(boss);

  await createGoalSuggestionsGenerateQueue(boss);
  await registerGoalSuggestionsGenerateWorker(boss);

  await createCyclesStartQueue(boss);
  await registerCyclesStartWorker(boss);

  // Closes finished cycles and starts the next ones (docs/specs/09-goals-and-cycles.md,
  // flow 4) — before the 07:30 Slack card, so the day's card has the new activities.
  await createCyclesEndQueue(boss);
  await registerCyclesEndWorker(boss);
  await boss.schedule(CYCLES_END_QUEUE, process.env.CYCLES_END_CRON || '0 7 * * *', {}, { tz: 'Asia/Kolkata' });

  // The old-plan email digest was removed (docs/specs/14-remove-old-plans.md),
  // but pg-boss keeps schedules in the database — so it's unscheduled here, or
  // a job with no worker would be created every morning. Safe to run every
  // start; delete once every environment has run it.
  await boss.unschedule('plan.daily-digest').catch(() => {});

  // The Slack morning card (docs/specs/11-slack-channel.md §6). This worker's
  // boss instance is the one maintenance-capable instance in the app (see
  // boss.ts vs. enqueue.ts), so all cron-shaped work is scheduled here. Does nothing until Slack is configured.
  await createSlackDailyPushQueue(boss);
  await registerSlackDailyPushWorker(boss);
  await boss.schedule(SLACK_DAILY_PUSH_QUEUE, process.env.SLACK_DAILY_PUSH_CRON || '30 7 * * *', {}, { tz: 'Asia/Kolkata' });

  console.log('Worker running. Registered queues: report.extract, report.normalise, report.analyse, goals.generate, goal-suggestions.generate, cycles.start, cycles.end, slack.daily-push');
}

main().catch((err) => {
  console.error('Worker failed to start:', err);
  process.exit(1);
});
