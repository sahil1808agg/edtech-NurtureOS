import { describe, it, expect } from 'vitest';
import { goalsNextActions, buildGoalsSummaryForChat, buildGoalsUpdateSummaryForChat, buildGoalEvidenceForChat, buildCheckpointQuestionForChat, buildCyclesFinishedForChat } from './summarize.js';

const goals = [
  { title: 'Prepare for the Maths Olympiad', area: 'maths' as const, horizon: '1_year' as const, cycleDays: 14, status: 'active' },
  { title: 'Be street smart', area: 'social_emotional' as const, horizon: '6_months' as const, cycleDays: 21, status: 'active' },
];

describe('goalsNextActions', () => {
  it('asks for the report first when there is none', () => {
    expect(goalsNextActions(true, false)).toEqual(['upload_report', 'build_plan_anyway']);
  });
  it('goes straight to the plan when there is a report', () => {
    expect(goalsNextActions(true, true)).toEqual(['build_plan']);
  });
  it('offers nothing when every goal already has a plan', () => {
    expect(goalsNextActions(false, false)).toEqual([]);
  });
});

describe('goals messages', () => {
  it('first goals with no report ask for the report by name', () => {
    const text = buildGoalsSummaryForChat(goals, [], { firstName: 'Reyansh', hasReport: false });
    expect(text).toContain('Done — the goals are set');
    expect(text).toContain('upload Reyansh’s latest school report');
    expect(text).not.toContain('Tap **Build a plan**');
  });

  it('first goals with a report go to the plan', () => {
    const text = buildGoalsSummaryForChat(goals, [], { firstName: 'Reyansh', hasReport: true });
    expect(text).toContain('Tap **Build a plan**');
    expect(text).not.toContain('school report');
  });

  it('updated goals with no report ask for the report', () => {
    const text = buildGoalsUpdateSummaryForChat({
      added: [goals[0]], goals, planOffered: true, hasReport: false, firstName: 'Reyansh',
    });
    expect(text).toContain('upload Reyansh’s latest school report');
  });

  it('names chosen goals that were not set, and why', () => {
    const text = buildGoalsSummaryForChat(goals, [], {
      hasReport: true,
      notSet: { overLimit: ['Learn the guitar'], unplanned: ['Speak Hindi at home'] },
    });
    expect(text).toContain('“Learn the guitar” didn\'t fit the time there is in a week');
    expect(text).toContain('I couldn\'t set up “Speak Hindi at home” just now');
  });
});

describe('buildGoalEvidenceForChat', () => {
  it('lists each goal with what the report says', () => {
    const text = buildGoalEvidenceForChat([
      { title: 'Prepare for the Maths Olympiad', status: 'going_well' },
      { title: 'Be street smart', status: 'no_evidence' },
    ]);
    expect(text).toContain('**Against the goals**');
    expect(text).toContain('- Prepare for the Maths Olympiad — Going well');
    expect(text).toContain('- Be street smart — Not in this report');
  });
  it('adds nothing without goals', () => {
    expect(buildGoalEvidenceForChat([])).toBe('');
  });
});

describe('cycle-end messages', () => {
  it('asks the checkpoint with the goal and focus', () => {
    const text = buildCheckpointQuestionForChat({
      area: 'reading_writing',
      goalTitle: 'Read short chapter books on their own',
      focus: 'Reading a page alone',
      checkpoint: 'Does Aarav read a page alone without help?',
    });
    expect(text).toContain('Last day of this Reading & writing cycle');
    expect(text).toContain('Does Aarav read a page alone without help?');
  });

  it('says what each finished cycle came to', () => {
    const text = buildCyclesFinishedForChat('Aarav', [
      { area: 'maths', goalTitle: 'Use money confidently', done: 8, scheduled: 10 },
      { area: 'music_movement', goalTitle: 'Swim confidently', done: 0, scheduled: 0 },
    ]);
    expect(text).toContain('Aarav’s cycles have finished');
    expect(text).toContain('Use money confidently — 8 of 10 sessions done');
    expect(text).toContain('Swim confidently — no sessions were scheduled');
  });
});
