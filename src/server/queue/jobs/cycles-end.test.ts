import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Goal, GoalCycle } from '../../db/goals.js';

const state = vi.hoisted(() => ({
  endingToday: [] as GoalCycle[],
  ended: [] as GoalCycle[],
  goals: [] as Goal[],
  alreadyAsked: new Set<string>(),
  completed: [] as Array<{ id: string; outcome: unknown }>,
  posts: [] as Array<{ content: string; toolResults: unknown }>,
}));

vi.mock('../../db/goals.js', () => ({
  getCyclesEndingOn: vi.fn(async () => state.endingToday),
  getCyclesEndedBefore: vi.fn(async () => state.ended),
  getGoals: vi.fn(async (_childId: string, opts?: { statuses?: string[] }) =>
    opts?.statuses ? state.goals.filter(g => opts.statuses!.includes(g.status)) : state.goals,
  ),
  markCheckpointAsked: vi.fn(async (id: string) => {
    if (state.alreadyAsked.has(id)) return false;
    state.alreadyAsked.add(id);
    return true;
  }),
  getCycleDays: vi.fn(async () => [
    { goalActivityId: 'a1', status: 'done' },
    { goalActivityId: 'a1', status: 'skipped' },
  ]),
  completeCycle: vi.fn(async (id: string, outcome: unknown) => {
    state.completed.push({ id, outcome });
    return true;
  }),
  CHECKPOINT_ANSWER_LABEL: { yes: 'Yes', partly: 'Partly', not_yet: 'Not yet' },
}));
vi.mock('../../db/plans.js', () => ({ getChild: vi.fn(async () => ({ id: 'child', familyId: 'fam', firstName: 'Aarav' })) }));
vi.mock('../../chat/background-jobs.js', () => ({
  postUnprompted: vi.fn(async (_c: string, _f: string, content: string, toolResults: unknown) => {
    state.posts.push({ content, toolResults });
  }),
}));
vi.mock('./cycles-start.js', () => ({ QUEUE: 'cycles.start' }));

const { runCyclesEnd } = await import('./cycles-end.js');

const cycle = (id: string, goalId: string, endDate: string, over: Partial<GoalCycle> = {}): GoalCycle => ({
  id, goalId, familyId: 'fam', childId: 'child', cycleNo: 1, startDate: '2027-01-01', endDate,
  focus: 'Reading a page alone', checkpoint: 'Does Aarav read a page alone?', status: 'active', outcome: null,
  checkpointAnswer: null, checkpointAskedAt: null, activities: [{ goalActivityId: 'a1', timesPerWeek: 2 }], ...over,
});
const goal = (id: string, status: Goal['status'] = 'active') =>
  ({ id, title: `Goal ${id}`, area: 'reading_writing', status, activities: [{ id: 'a1', title: 'Shared reading', status: 'active' }] }) as unknown as Goal;

beforeEach(() => {
  state.endingToday = [];
  state.ended = [];
  state.goals = [];
  state.alreadyAsked = new Set();
  state.completed = [];
  state.posts = [];
});

describe('runCyclesEnd', () => {
  it('asks the checkpoint of a cycle ending today, once, with its buttons', async () => {
    state.goals = [goal('g1')];
    state.endingToday = [cycle('c1', 'g1', '2027-01-14')];
    const queue = vi.fn();

    expect(await runCyclesEnd('2027-01-14', queue)).toEqual({ asked: 1, closed: 0 });
    expect(await runCyclesEnd('2027-01-14', queue)).toEqual({ asked: 0, closed: 0 });

    expect(state.posts).toHaveLength(1);
    expect(state.posts[0].toolResults).toEqual({ actions: ['checkpoint_yes', 'checkpoint_partly', 'checkpoint_not_yet'], cycleId: 'c1' });
    expect(queue).not.toHaveBeenCalled();
  });

  it('closes an ended cycle with its outcome and queues the next cycle for that goal only', async () => {
    state.goals = [goal('g1'), goal('g2')];
    state.ended = [cycle('c1', 'g1', '2027-01-14', { checkpointAnswer: 'partly' })];
    const queue = vi.fn(async () => 'job-1');

    expect(await runCyclesEnd('2027-01-15', queue)).toEqual({ asked: 0, closed: 1 });

    expect(state.completed[0]).toMatchObject({
      id: 'c1',
      outcome: { activities: [{ goalActivityId: 'a1', scheduled: 2, done: 1, skipped: 1 }], checkpointAnswer: 'Partly' },
    });
    expect(queue).toHaveBeenCalledOnce();
    const [data, key] = queue.mock.calls[0] as unknown as [{ next: { goalIds: string[]; intro: string } }, string];
    expect(data.next.goalIds).toEqual(['g1']);
    expect(data.next.intro).toContain('Goal g1 — 1 of 2 sessions done');
    expect(key).toBe('cycles:child');
    expect(state.posts).toHaveLength(0); // cycles.start posts the result
  });

  it("closes a cycle whose goal is no longer active, but doesn't start another", async () => {
    state.goals = [goal('g1', 'retired')];
    state.ended = [cycle('c1', 'g1', '2027-01-14')];
    const queue = vi.fn();

    await runCyclesEnd('2027-01-15', queue);

    expect(state.completed.map(c => c.id)).toEqual(['c1']);
    expect(queue).not.toHaveBeenCalled();
  });

  it('tells the parent how to start the next cycle when a plan is already being built', async () => {
    state.goals = [goal('g1')];
    state.ended = [cycle('c1', 'g1', '2027-01-14')];

    await runCyclesEnd('2027-01-15', vi.fn(async () => null));

    expect(state.posts).toHaveLength(1);
    expect(state.posts[0].content).toContain('Tap **Build a plan**');
    expect(state.posts[0].toolResults).toEqual({ actions: ['build_plan'] });
  });
});
