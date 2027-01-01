import '../../test/load-env.js';
import { getBoss } from './boss.js';
import { createReportExtractQueue, registerReportExtractWorker } from './jobs/report-extract.js';
import { createReportNormaliseQueue, registerReportNormaliseWorker } from './jobs/report-normalise.js';
import { createReportAnalyseQueue, registerReportAnalyseWorker } from './jobs/report-analyse.js';
import { createPlanGenerateQueue, registerPlanGenerateWorker } from './jobs/plan-generate.js';
import { createPlanScheduleQueue, registerPlanScheduleWorker } from './jobs/plan-schedule.js';
import { createGoalsGenerateQueue, registerGoalsGenerateWorker } from './jobs/goals-generate.js';
import { createCyclesStartQueue, registerCyclesStartWorker } from './jobs/cycles-start.js';
import { createCyclesEndQueue, registerCyclesEndWorker, QUEUE as CYCLES_END_QUEUE } from './jobs/cycles-end.js';
import { createGoalSuggestionsGenerateQueue, registerGoalSuggestionsGenerateWorker } from './jobs/goal-suggestions-generate.js';
import { createCheckinProcessQueue, registerCheckinProcessWorker } from './jobs/checkin-process.js';
import { createDailyDigestQueue, registerDailyDigestWorker, QUEUE as DAILY_DIGEST_QUEUE } from './jobs/daily-digest.js';
import { createSlackDailyPushQueue, registerSlackDailyPushWorker, QUEUE as SLACK_DAILY_PUSH_QUEUE } from './jobs/slack-daily-push.js';

async function main() {
  const boss = await getBoss();

  await createReportExtractQueue(boss);
  await registerReportExtractWorker(boss);

  await createReportNormaliseQueue(boss);
  await registerReportNormaliseWorker(boss);

  await createReportAnalyseQueue(boss);
  await registerReportAnalyseWorker(boss);

  await createPlanGenerateQueue(boss);
  await registerPlanGenerateWorker(boss);

  await createPlanScheduleQueue(boss);
  await registerPlanScheduleWorker(boss);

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

  await createCheckinProcessQueue(boss);
  await registerCheckinProcessWorker(boss);

  await createDailyDigestQueue(boss);
  await registerDailyDigestWorker(boss);
  // This worker's boss instance is the one maintenance-capable instance in
  // the app (see boss.ts vs. enqueue.ts, which explicitly disables
  // schedule/supervise) — scheduling the digest here, not from the web
  // process, keeps a single owner for all cron-shaped work.
  await boss.schedule(DAILY_DIGEST_QUEUE, '0 8 * * *', {}, { tz: 'Asia/Kolkata' });

  // The Slack morning card (docs/specs/11-slack-channel.md §6) — scheduled
  // here for the same reason. Does nothing until Slack is configured.
  await createSlackDailyPushQueue(boss);
  await registerSlackDailyPushWorker(boss);
  await boss.schedule(SLACK_DAILY_PUSH_QUEUE, process.env.SLACK_DAILY_PUSH_CRON || '30 7 * * *', {}, { tz: 'Asia/Kolkata' });

  console.log('Worker running. Registered queues: report.extract, report.normalise, report.analyse, plan.generate, plan.schedule, goals.generate, goal-suggestions.generate, cycles.start, cycles.end, checkin.process, plan.daily-digest, slack.daily-push');
}

main().catch((err) => {
  console.error('Worker failed to start:', err);
  process.exit(1);
});
