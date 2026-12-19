import { describe, it, expect } from 'vitest';
import { chatNextStep, nextStepPrompt, CHAT_NEXT_STEPS } from './chat-next-step.js';
import { buildFindingsSummaryForChat } from '../server/chat/summarize.js';

const state = { hasGoals: false, hasReportFindings: false, reportInProgress: false, hasActivePlan: false };

describe('chatNextStep', () => {
  it('starts with goals', () => {
    expect(chatNextStep(state)).toBe('set_goals');
    // A report alone doesn't skip goals.
    expect(chatNextStep({ ...state, hasReportFindings: true })).toBe('set_goals');
  });
  it('asks for the report once goals are set', () => {
    expect(chatNextStep({ ...state, hasGoals: true })).toBe('upload_report');
  });
  it('waits while the report is read', () => {
    expect(chatNextStep({ ...state, hasGoals: true, reportInProgress: true })).toBe('report_in_progress');
  });
  it('offers the plan once the report is in', () => {
    expect(chatNextStep({ ...state, hasGoals: true, hasReportFindings: true })).toBe('build_plan');
  });
  it('is plan ready once a plan runs, report or not', () => {
    expect(chatNextStep({ ...state, hasGoals: true, hasActivePlan: true })).toBe('plan_ready');
    expect(chatNextStep({ ...state, hasGoals: true, hasActivePlan: true, reportInProgress: true })).toBe('plan_ready');
  });
});

describe('nextStepPrompt', () => {
  it('names the child in every placeholder or intro', () => {
    for (const step of CHAT_NEXT_STEPS) {
      const p = nextStepPrompt(step, 'Asha');
      expect(`${p.placeholder} ${p.intro}`).toContain('Asha');
    }
  });
  it('asks what to excel at before any goals', () => {
    expect(nextStepPrompt('set_goals', 'Asha').placeholder).toBe('What would you like Asha to excel at? e.g. maths, swimming, more confidence');
  });
  it('offers the report upload and the no-report plan as actions', () => {
    const actions = nextStepPrompt('upload_report', 'Asha').examples.map(e => e.action).filter(Boolean);
    expect(actions).toEqual(['upload_report', 'build_plan_anyway']);
  });
  it('nudges to the Today tab once the plan runs', () => {
    expect(nextStepPrompt('plan_ready', 'Asha').placeholder).toContain('Today tab');
  });
});

describe('findings message', () => {
  const findings = [{ kind: 'strength' as const, area: 'maths' as const, statement: 'Counts to 500.' }];
  it('without goals, leads to setting goals', () => {
    expect(buildFindingsSummaryForChat(findings, false)).toContain('turn them into long-term goals');
  });
  it('with goals, shows how the report lines up with them instead', () => {
    const text = buildFindingsSummaryForChat(findings, false, [{ title: 'Prepare for the Maths Olympiad', status: 'going_well' }]);
    expect(text).not.toContain('turn them into long-term goals');
    expect(text).toContain('- Prepare for the Maths Olympiad — Going well');
  });
});
