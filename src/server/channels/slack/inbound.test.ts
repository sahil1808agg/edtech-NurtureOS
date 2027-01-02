import { describe, it, expect } from 'vitest';
import { mentionsToday } from './inbound.js';

describe('mentionsToday', () => {
  it('spots a message about today, however it is written', () => {
    for (const text of ['what are today’s activiies', "What's on today?", 'todays plan', 'TODAY', 'can we skip football today']) {
      expect(mentionsToday(text), text).toBe(true);
    }
  });

  it('leaves other messages alone', () => {
    for (const text of ['what should we do tomorrow', 'how is reading going', 'todaysomething', 'yesterday was fun']) {
      expect(mentionsToday(text), text).toBe(false);
    }
  });
});
