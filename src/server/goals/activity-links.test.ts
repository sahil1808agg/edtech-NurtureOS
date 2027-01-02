import { describe, it, expect } from 'vitest';
import { nearbyFromSteps } from './activity-links.js';

describe('nearbyFromSteps', () => {
  it('reads the places out of the "Try one of these nearby" step', () => {
    const steps = [
      'Book a beginner session.',
      'Try one of these nearby:\n' +
        '- Go Alpha Kids — 4.8★ — 0.3 km — Nallagandla, Hyderabad — https://maps.google.com/?cid=1\n' +
        '- Sportybeans — 3.0 km — Chanda Nagar, Hyderabad — https://maps.google.com/?cid=2\n' +
        '- Park Club — Miyapur, Hyderabad',
    ];
    expect(nearbyFromSteps(steps)).toEqual([
      { name: 'Go Alpha Kids', distanceKm: 0.3, url: 'https://maps.google.com/?cid=1' },
      { name: 'Sportybeans', distanceKm: 3, url: 'https://maps.google.com/?cid=2' },
      { name: 'Park Club', distanceKm: null, url: null },
    ]);
  });

  it('finds nothing when there is no such step', () => {
    expect(nearbyFromSteps(['Find a local class.'])).toEqual([]);
  });
});
