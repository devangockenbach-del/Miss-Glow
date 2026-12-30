import { expect, test } from 'bun:test';
import { formatEndDate, parseEndDate } from '../src/core/endDate.js';

const now = new Date('2026-12-30T02:15:00Z'); // Tue Dec 29, 9:15 PM ET
const read = (t, at = now) => { const r = parseEndDate(t, at); return r.error ? 'error' : r.date.toISOString(); };

for (const [text, iso] of [
  ['Jan 8', '2027-01-09T04:59:00.000Z'],
  ['Friday, Jan 8th', '2027-01-09T04:59:00.000Z'],
  ['January 8 at 6pm ET', '2027-01-08T23:00:00.000Z'],
  ['jan 8 2:30 pm', '2027-01-08T19:30:00.000Z'],
  ['1/8', '2027-01-09T04:59:00.000Z'],
  ['1/8/27 18:00', '2027-01-08T23:00:00.000Z'],
  ['2027-01-08 noon', '2027-01-08T17:00:00.000Z'],
  ['tomorrow 5pm', '2026-12-30T22:00:00.000Z'],
  ['tonight', '2026-12-30T04:59:00.000Z'],
  ['friday', '2027-01-02T04:59:00.000Z'],
  ['Thursday 5pm', '2026-12-31T22:00:00.000Z'],
  ['tuesday 5pm', '2027-01-05T22:00:00.000Z'], // 5pm today has passed
  ['Mar 20', '2027-03-21T03:59:00.000Z'], // daylight saving
  ['Dec 20', 'error'], ['Dec 20 2026', 'error'], ['Feb 30', 'error'], ['13/1', 'error'],
  ['soon', 'error'], ['', 'error'], ['jan 8 6', 'error'], ['jan 8 25:00', 'error'], ['jan 8 13pm', 'error'], ['8', 'error'],
]) test(`"${text}"`, () => expect(read(text)).toBe(iso));

test('the label shown to the team reads back as the same moment', () => {
  const { date } = parseEndDate('Jan 8 6pm', now);
  expect(formatEndDate(date)).toBe('Fri, Jan 8 at 6:00 PM ET');
  expect(read('Fri, Jan 8 2027 at 6:00 PM ET')).toBe(date.toISOString());
});
