import { createHmac } from 'node:crypto';
import { describe, it, expect, beforeAll } from 'vitest';
import { verifySlackRequest } from './verify.js';
import { signSlackLinkToken, verifySlackLinkToken } from './link-token.js';
import { markdownToMrkdwn, splitForSections, chatMessage, todayCard, encodeButton, decodeButton, welcomeMessage, ADD_CHILD_ACTION_ID, type ButtonPayload } from './format.js';
import { slackUserFrom } from './client.js';

const SECRET = 'test-signing-secret';

function sign(body: string, ts: number, secret = SECRET): string {
  return `v0=${createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')}`;
}

describe('verifySlackRequest', () => {
  const now = 1_800_000_000;
  const body = '{"type":"event_callback"}';

  it('accepts a correctly signed, fresh request', () => {
    expect(verifySlackRequest(body, { timestamp: String(now), signature: sign(body, now) }, SECRET, now)).toBe(true);
  });
  it('rejects a tampered body', () => {
    expect(verifySlackRequest(`${body} `, { timestamp: String(now), signature: sign(body, now) }, SECRET, now)).toBe(false);
  });
  it('rejects the wrong secret', () => {
    expect(verifySlackRequest(body, { timestamp: String(now), signature: sign(body, now, 'other') }, SECRET, now)).toBe(false);
  });
  it('rejects a request older than five minutes (replay)', () => {
    const old = now - 301;
    expect(verifySlackRequest(body, { timestamp: String(old), signature: sign(body, old) }, SECRET, now)).toBe(false);
  });
  it('rejects missing headers or secret', () => {
    expect(verifySlackRequest(body, { timestamp: null, signature: sign(body, now) }, SECRET, now)).toBe(false);
    expect(verifySlackRequest(body, { timestamp: String(now), signature: null }, SECRET, now)).toBe(false);
    expect(verifySlackRequest(body, { timestamp: String(now), signature: sign(body, now) }, undefined, now)).toBe(false);
  });
});

describe('Slack link token', () => {
  beforeAll(() => {
    process.env.SLACK_LINK_TOKEN_SECRET = 'link-secret';
  });
  const who = { teamId: 'T1', userId: 'U1', dmChannelId: 'D1' };

  it('round-trips', () => {
    const token = signSlackLinkToken(who);
    expect(verifySlackLinkToken(token)).toMatchObject(who);
  });
  it('expires after 30 minutes', () => {
    const issued = Date.now();
    const token = signSlackLinkToken(who, issued);
    expect(verifySlackLinkToken(token, issued + 29 * 60 * 1000)).not.toBeNull();
    expect(verifySlackLinkToken(token, issued + 31 * 60 * 1000)).toBeNull();
  });
  it('rejects a changed payload', () => {
    const [, mac] = signSlackLinkToken(who).split('.');
    const forged = Buffer.from(JSON.stringify({ ...who, userId: 'U2', exp: 9_999_999_999 })).toString('base64url');
    expect(verifySlackLinkToken(`${forged}.${mac}`)).toBeNull();
    expect(verifySlackLinkToken('garbage')).toBeNull();
  });
});

describe('markdownToMrkdwn', () => {
  it('converts bold, italic, headings, bullets and links', () => {
    expect(markdownToMrkdwn('**Goals** for *Aarav*')).toBe('*Goals* for _Aarav_');
    expect(markdownToMrkdwn('## This week')).toBe('*This week*');
    expect(markdownToMrkdwn('- one\n* two')).toBe('• one\n• two');
    expect(markdownToMrkdwn('See [the plan](https://x.test/p)')).toBe('See <https://x.test/p|the plan>');
  });
  it('escapes Slack control characters', () => {
    expect(markdownToMrkdwn('3 < 5 & 7 > 2')).toBe('3 &lt; 5 &amp; 7 &gt; 2');
  });
  it('leaves code alone', () => {
    expect(markdownToMrkdwn('Run `a **b**` now')).toBe('Run `a **b**` now');
  });
});

describe('splitForSections', () => {
  it('keeps every chunk under the limit, splitting at paragraphs', () => {
    const para = 'word '.repeat(150).trim();
    const chunks = splitForSections([para, para, para, para, para].join('\n\n'), 2000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(2000);
  });
});

describe('buttons', () => {
  it('round-trip and reject junk', () => {
    const payload: ButtonPayload = { kind: 'activity', c: 'child-1', src: 'goal', a: 'act-1', status: 'done' };
    expect(decodeButton(encodeButton(payload))).toEqual(payload);
    expect(decodeButton('not json')).toBeNull();
    expect(decodeButton(JSON.stringify({ kind: 'nope', c: 'x' }))).toBeNull();
    expect(decodeButton(undefined)).toBeNull();
  });

  it('a finished message carries its next-step actions as buttons; a pending one has none', () => {
    const base = { content: 'Goals ready', childId: 'c1', firstName: 'Aarav', toolResults: { actions: ['build_plan', 'nonsense'] } };
    const done = chatMessage({ ...base, status: 'complete' });
    const actions = done.blocks!.find(b => b.type === 'actions') as { elements: Array<{ value: string; text: { text: string } }> };
    expect(actions.elements).toHaveLength(1);
    expect(actions.elements[0].text.text).toBe('Build a plan');
    expect(decodeButton(actions.elements[0].value)).toEqual({ kind: 'action', c: 'c1', action: 'build_plan' });

    const pending = chatMessage({ ...base, status: 'pending' });
    expect(pending.blocks!.some(b => b.type === 'actions')).toBe(false);
    expect(pending.text.startsWith('⏳')).toBe(true);
  });
});

describe('todayCard', () => {
  it('shows buttons for activities still to do and the status for the rest', () => {
    const card = todayCard({
      childId: 'c1',
      firstName: 'Meera',
      activities: [
        { id: 'a1', title: 'Number hunt', instructions: 'Find numbers around the house.', estimatedMinutes: 15, source: 'goal', dayStatus: 'todo' },
        { id: 'a2', title: 'Story time', instructions: 'Read together.', estimatedMinutes: null, source: 'goal', dayStatus: 'done' },
      ],
    });
    expect(card.text).toBe('1 activity for Meera today.');
    const actions = card.blocks!.filter(b => b.type === 'actions') as Array<{ elements: Array<{ value: string }> }>;
    expect(actions).toHaveLength(1);
    expect(decodeButton(actions[0].elements[1].value)).toEqual({ kind: 'activity', c: 'c1', src: 'goal', a: 'a1', status: 'skipped' });
    expect(JSON.stringify(card.blocks)).toContain('✅ Done');
  });

  it('links the resource, or the nearby places for an outing', () => {
    const base = { instructions: 'Do it.', estimatedMinutes: 15, source: 'goal' as const, dayStatus: 'todo' as const };
    const card = todayCard({
      childId: 'c1',
      firstName: 'Meera',
      activities: [
        { ...base, id: 'a1', title: 'E-book', resource: { title: 'Oxford Owl', url: 'https://example.org/owl' } },
        { ...base, id: 'a2', title: 'Art class', nearby: [{ name: 'Creative Space', distanceKm: 2.3, url: 'https://maps.google.com/?cid=1' }, { name: 'Art Hub', distanceKm: null, url: null }] },
        { ...base, id: 'a3', title: 'Puzzle' },
      ],
    });
    const contexts = card.blocks!.filter(b => b.type === 'context').map(b => JSON.stringify(b));
    expect(contexts.some(c => c.includes('📖 <https://example.org/owl|Oxford Owl>'))).toBe(true);
    expect(contexts.some(c => c.includes('📍 Nearby: <https://maps.google.com/?cid=1|Creative Space> (2.3 km) · Art Hub'))).toBe(true);
    expect(contexts).toHaveLength(2);
  });

  it('lists the steps, leaving the nearby places to their own line', () => {
    const card = todayCard({
      childId: 'c1',
      firstName: 'Meera',
      activities: [{
        id: 'a1', title: 'Puzzles', instructions: 'Solve them.', estimatedMinutes: 15, source: 'goal', dayStatus: 'todo',
        steps: ['Puzzle 1: 3 cats have how many legs? (12)', 'Try one of these nearby:\n- Club — 1 km'],
      }],
    });
    const section = JSON.stringify(card.blocks!.find(b => b.type === 'section'));
    expect(section).toContain('1. Puzzle 1: 3 cats have how many legs? (12)');
    expect(section).not.toContain('Try one of these nearby');
  });

  it('says where a skipped activity moved to', () => {
    const activity = { id: 'a1', title: 'Number hunt', instructions: 'Find numbers.', estimatedMinutes: 15, source: 'goal' as const, dayStatus: 'skipped' as const };
    const moved = todayCard({ childId: 'c1', firstName: 'Meera', activities: [{ ...activity, movedTo: '2027-01-04' }] });
    expect(JSON.stringify(moved.blocks)).toContain('⏭ Skipped today — moved to Mon 4 Jan');
    const stayed = todayCard({ childId: 'c1', firstName: 'Meera', activities: [{ ...activity, movedTo: null }] });
    expect(JSON.stringify(stayed.blocks)).toContain('⏭ Skipped today"');
  });
});

describe('welcomeMessage', () => {
  it('greets by first name and offers the Add your child button', () => {
    const message = welcomeMessage('Priya Sharma');
    expect(message.text.startsWith('Hi Priya 👋')).toBe(true);
    const actions = message.blocks!.find(b => b.type === 'actions') as { elements: Array<{ action_id: string }> };
    expect(actions.elements[0].action_id).toBe(ADD_CHILD_ACTION_ID);
  });

  it('says a plain hello without a name', () => {
    expect(welcomeMessage().text.startsWith('Hi 👋')).toBe(true);
    expect(welcomeMessage('  ').text.startsWith('Hi 👋')).toBe(true);
  });
});

describe('slackUserFrom', () => {
  it('prefers the real name and lower-cases the email', () => {
    expect(slackUserFrom({ id: 'U1', real_name: 'x', profile: { real_name: 'Priya Sharma', display_name: 'priya', email: ' Priya@Example.com ' } }))
      .toEqual({ id: 'U1', name: 'Priya Sharma', email: 'priya@example.com', isBot: false });
  });

  it('has no email when Slack hides it', () => {
    expect(slackUserFrom({ id: 'U1', profile: { display_name: 'priya' } })).toEqual({ id: 'U1', name: 'priya', email: null, isBot: false });
  });
});
