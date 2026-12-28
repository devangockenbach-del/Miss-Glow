import { describe, expect, test } from 'bun:test';
import { brandName, brandStats, groupDeals } from '../src/brandStats.js';

describe('brandName', () => {
  for (const [title, name] of [
    ['🚨 BANGER RETAINER CAMPAIGN: SACHEU 🚨', 'SACHEU'],
    ['🚨RETAINER CAMPAIGN: ZENA NUTRITION MONTH 3🚨', 'ZENA NUTRITION'],
    ['# 🚨 LAST CHANCE: ZENA NUTRITION MONTH 3 RETAINERS 🚨  **⏳ SPOTS ARE FILLING UP**', 'ZENA NUTRITION'],
    ['🚨 Labo-h Retainer 🚨', 'Labo-h'],
    ['d’Alba Campaign (3 spots left)!!', "d'Alba"],
    ['SKIN1004 Month 10', 'SKIN1004'],
    ['🚨', '🚨'],
  ]) test(title, () => expect(brandName(title)).toBe(name));
});

test('groups by shared review channel or first word', () => {
  const g = groupDeals([
    { id: 1, title: 'Forchics Foundation', submissions_channel_id: 'a' },
    { id: 2, title: 'ForChics Perfume/Body Oil Campaign', submissions_channel_id: 'b' },
    { id: 3, title: 'Wonderskin', submissions_channel_id: 'c' },
    { id: 4, title: 'Glow set', submissions_channel_id: 'c' },
  ]);
  expect(g.map((x) => [x.brand, [...x.ids]])).toEqual([['Forchics', [1, 2]], ['Wonderskin', [3, 4]]]);
});

test('counts', () => {
  const app = (deal_id, discord_id, status) => ({ deal_id, discord_id, status });
  const [s, ...rest] = brandStats({
    deals: [{ id: 1, title: 'Celimax' }, { id: 2, title: 'Celimax Month 2' }, { id: 3, title: 'T' }],
    applications: [
      app(1, 'a', 'approved'), app(2, 'a', 'floater'), app(1, 'b', 'floater'), app(2, 'b', 'pending'),
      app(1, 'c', 'waitlisted'), app(1, 'd', 'passed'), app(1, 'staff', 'approved'), app(3, 'staff', 'approved'),
    ],
    gmvById: new Map([['a', '1000'], ['b', 0], ['c', null], ['staff', 9e6]]),
    staffIds: new Set(['staff']),
  });
  expect(rest).toEqual([]);
  // a creator applying to two months counts once in GMV and accepted; $0 counts, unknown doesn't
  expect(s).toEqual({ brand: 'Celimax', applications: 6, creators: 4, avgGmv: 500, withGmv: 2, accepted: 2, floaters: 1, pending: 1, waitlisted: 1, passed: 1 });
});
