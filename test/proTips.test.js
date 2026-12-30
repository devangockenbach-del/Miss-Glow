import { expect, test } from 'bun:test';
import { PRO_TIPS, TIP_MEMORY, commandMention, pickTip } from '../src/proTips.js';

test('tips fit in an embed, have unique keys and only mention real commands', async () => {
  expect(new Set(PRO_TIPS.map((t) => t.key)).size).toBe(PRO_TIPS.length);
  const src = await Bun.file(new URL('../src/commands.js', import.meta.url)).text();
  for (const t of PRO_TIPS) {
    const used = [];
    const text = t.body((n) => { used.push(n); return `/${n}`; }, { limit: 5 }).join('\n\n');
    expect(`💡 Pro tip: ${t.title}`.length).toBeLessThan(256);
    expect(text).not.toMatch(/undefined|babe|—/i);
    for (const name of used) for (const part of name.split(' ')) expect(src).toContain(`setName('${part}')`);
  }
});
test('command mentions', () => {
  expect(commandMention(new Map([['accounts', '9']]))('accounts add')).toBe('</accounts add:9>');
  expect(commandMention(null)('gmv-stats')).toBe('`/gmv-stats`');
});
test('no repeats until most tips have had a turn, and every tip shows up', () => {
  const log = [];
  for (let i = 0; i < 400; i++) log.unshift(pickTip(log).key);
  for (let i = 0; i < log.length - TIP_MEMORY; i++) expect(new Set(log.slice(i, i + TIP_MEMORY + 1)).size).toBe(TIP_MEMORY + 1);
  expect(new Set(log).size).toBe(PRO_TIPS.length);
});

// Runs the real scheduler over five simulated weeks, one tick every 20 minutes.
const script = `
import { mock, setSystemTime } from 'bun:test';
const S = (p) => new URL('../src/' + p, 'file://${import.meta.dir}/').href;
const mode = process.env.MODE;
const drops = [{ id: 0, kind: 'truefalse', ref: 'fake-discount', posted_at: '2026-12-29T17:06:25Z', answered: true }];
const from = (table) => {
  let patch = null, lim = Infinity, desc = false; const f = [];
  const run = () => {
    if (mode === 'dbdown') return { data: null, error: { message: 'down' } };
    let r = (table === 'drops' ? drops : table === 'creators' ? Array.from({ length: 6 }, () => ({ gmv_30d_fastmoss: 100 })) : []).filter((x) => f.every((t) => t(x)));
    if (patch) r.forEach((x) => Object.assign(x, patch));
    if (desc) r = [...r].sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
    return { data: r.slice(0, lim), error: null, count: 0 };
  };
  const q = { select: () => q, update: (p) => { patch = p; return q; },
    insert: async (d) => { drops.push({ id: drops.length, answered: false, posted_at: new Date().toISOString(), ...d }); return { error: null }; },
    eq: (k, v) => { f.push((x) => x[k] === v); return q; }, neq: (k, v) => { f.push((x) => x[k] !== v); return q; },
    gte: (k, v) => { f.push((x) => x[k] >= v); return q; }, lte: (k, v) => { f.push((x) => x[k] != null && x[k] <= v); return q; },
    not: (k) => { f.push((x) => x[k] != null); return q; }, order: () => { desc = true; return q; }, limit: (n) => { lim = n; return q; },
    then: (a, b) => Promise.resolve(run()).then(a, b) };
  return q;
};
mock.module(S('core/db.js'), () => ({ allRows: async () => [], getSync: async () => null, setSync: async () => {}, upsertRows: async () => {}, supabase: { from } }));
const { runDrops } = await import(S('drops.js'));
let sent = 0;
const quietFor = mode === 'busy' ? 60e3 : 3600e3;
const ch = { id: '1560442127719338057', send: async () => ({ id: String(++sent), url: '' }), messages: { fetch: async (a) => (typeof a === 'object' ? [{ author: { bot: false }, createdTimestamp: Date.now() - quietFor }] : null) } };
const money = { id: 'mm', type: 0, name: 'money-moves' };
const map = new Map([[ch.id, ch], [money.id, money]]); map.find = (fn) => [...map.values()].find(fn);
const guild = { id: '42', channels: { cache: map }, commands: { fetch: async () => [{ name: 'gmv-stats', id: '1' }] } };
for (let t = Date.parse('2026-12-30T05:00:00Z'); t < Date.parse('2027-02-03T05:00:00Z'); t += 20 * 60e3) { setSystemTime(new Date(t)); await runDrops(guild); }
console.log('RESULT' + JSON.stringify({ sent, drops: drops.slice(1).map((d) => [d.kind, d.posted_at]) }));
process.exit(0);
`;
async function simulate(mode) {
  const proc = Bun.spawn([process.execPath, '-e', script], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, MODE: mode, DISCORD_TOKEN: 'x', CLIENT_ID: '1', GUILD_ID: '42', VERIFIED_ROLE_ID: '2', START_HERE_CHANNEL_ID: '3', TICKET_CATEGORY_ID: '4', ONBOARDING_CALL_URL: 'x' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const line = out.split('\n').find((l) => l.startsWith('RESULT'));
  if (!line) throw new Error(err || out);
  const r = JSON.parse(line.slice(6));
  const et = (iso, o) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', ...o }).format(new Date(iso));
  const rows = r.drops.map(([kind, at]) => ({ kind, at: Date.parse(at), date: et(at, {}), day: et(at, { weekday: 'short' }).slice(0, 3), hour: Number(et(at, { hour: '2-digit', hourCycle: 'h23' })) }));
  return { sent: r.sent, tips: rows.filter((x) => x.kind === 'protip'), drops: rows.filter((x) => x.kind !== 'protip') };
}

test('one tip every day, engagement drops at most every other weekday', async () => {
  const { tips, drops } = await simulate('normal');
  expect(tips).toHaveLength(35);
  expect(new Set(tips.map((t) => t.date)).size).toBe(35);
  if (process.env.SHOW) console.log(drops.map((d) => `${d.day} ${d.date} ${d.hour}h ${d.kind}`).join('\n'), tips[0]);
  for (let i = 1; i < drops.length; i++) expect((Date.parse(drops[i].date) - Date.parse(drops[i - 1].date)) / 864e5).toBeGreaterThanOrEqual(2);
  expect(drops.every((d) => !['Sat', 'Sun'].includes(d.day))).toBe(true);
  expect(drops.length).toBeGreaterThanOrEqual(14);
  expect(drops.some((d) => d.kind === 'glowreport' && d.date.startsWith('2027-01'))).toBe(true);
  expect(drops.filter((d) => d.kind === 'receipts').length).toBeGreaterThanOrEqual(3);
  for (const d of drops) for (const t of tips) expect(Math.abs(d.at - t.at)).toBeGreaterThanOrEqual(2 * 3600e3);
});
test('a busy chat still gets its tip, by 7pm', async () => {
  const { tips, drops } = await simulate('busy');
  expect(tips).toHaveLength(35);
  expect(tips.every((t) => t.hour === 19)).toBe(true);
  expect(drops).toHaveLength(0);
});
test('nothing posts when the database is down', async () => {
  expect((await simulate('dbdown')).sent).toBe(0);
});
