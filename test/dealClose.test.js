// Runs in its own process, since router.test.js mocks deals.js globally.
import { expect, test } from 'bun:test';

const script = `
import { mock } from 'bun:test';
const S = (p) => new URL('../src/' + p, 'file://${import.meta.dir}/').href;
const YAP = '1560442127719338057';
const past = new Date(Date.now() - 1000).toISOString(), future = new Date(Date.now() + 9e6).toISOString();
const mk = (id, status, ends_at) => ({ id, title: '🚨 Labo-h Retainer 🚨', status, ends_at, post_channel_id: '777', message_id: 'm' + id });
const deals = [mk('ended', 'open', past), mk('gone', 'open', past), mk('later', 'open', future), mk('none', 'open', null), mk('manual', 'closed', past)];
// Small stand-in for the database that really applies the filters
const from = (table) => {
  let patch = null; const tests = [];
  const run = () => {
    const hit = (table === 'brand_deals' ? deals : []).filter((r) => tests.every((t) => t(r)));
    if (patch) hit.forEach((r) => Object.assign(r, patch));
    return { data: hit.map((r) => ({ ...r })), error: null, count: 3 };
  };
  const q = {
    update: (p) => { patch = p; return q; }, select: () => q, insert: () => { throw new Error('should not apply'); },
    eq: (k, v) => { tests.push((r) => r[k] === v); return q; },
    lte: (k, v) => { tests.push((r) => r[k] != null && r[k] <= v); return q; },
    maybeSingle: async () => ({ data: table === 'creators' ? { discord_id: 'u' } : run().data[0] || null }),
    then: (a, b) => Promise.resolve(run()).then(a, b),
  };
  return q;
};
mock.module(S('core/db.js'), () => ({ allRows: async () => [], getSync: async () => null, setSync: async () => {}, upsertRows: async () => {}, supabase: { from } }));
const { closeEndedDeals, cmdCloseDeal, dealApplyButton } = await import(S('deals.js'));
const yap = [], edits = [], replies = [];
const post = (id) => ({ edit: async (e) => edits.push([id, e]), embeds: [{ description: 'd', fields: [{ name: 'Old', value: 'x' }] }],
  components: [{ components: [{ customId: 'deal:apply:' + id.slice(1) }] }] });
const guild = { id: '42',
  channels: { cache: new Map([[YAP, { id: YAP, send: async (m) => yap.push(m) }]]),
    fetch: async () => ({ messages: { fetch: async (id) => { if (id === 'mgone') throw new Error('Unknown Message'); return post(id); } } }) } };
const member = { roles: { cache: new Map([['2', 1], ['staff', 1]]) }, permissions: { has: () => true } };
const base = { guild, member, user: { id: 'u' }, deferReply: async () => {}, reply: async (m) => replies.push(m.content), editReply: async (m) => replies.push(m.content) };

await dealApplyButton(base, 'ended'); // ended but not swept yet
await Promise.all([closeEndedDeals(guild), closeEndedDeals(guild)]);
await closeEndedDeals(guild);
const swept = { yap: [...yap], edits: [...edits], statuses: Object.fromEntries(deals.map((d) => [d.id, d.status])) };
edits.length = 0;
const close = (id, end) => cmdCloseDeal({ ...base, options: { getString: (o) => o === 'end_date' ? end : 'https://discord.com/channels/1560417574964170783/1560461920551837748/' + id } });
guild.channels.fetch = async () => ({ messages: { fetch: async () => post('mnone') } });
await close('1579623296838803666', 'tomorrow 6pm');
await close('1579623296838803666', 'whenever');
console.log('RESULT' + JSON.stringify({ swept, replies, edits, none: deals[3] }));
process.exit(0);
`;

test('ended deals close once, announce once, and open ones can be scheduled', async () => {
  const proc = Bun.spawn([process.execPath, '-e', script], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, DISCORD_TOKEN: 'x', CLIENT_ID: '1', GUILD_ID: '42', VERIFIED_ROLE_ID: '2', START_HERE_CHANNEL_ID: '3', TICKET_CATEGORY_ID: '4', ONBOARDING_CALL_URL: 'x', STAFF_ROLE_ID: 'staff' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const line = out.split('\n').find((l) => l.startsWith('RESULT'));
  if (!line) throw new Error(err || out);
  const { swept, replies, edits, none } = JSON.parse(line.slice(6));

  expect(swept.statuses).toEqual({ ended: 'closed', gone: 'closed', later: 'open', none: 'open', manual: 'closed' });
  expect(swept.yap).toHaveLength(2); // a deleted post still gets announced
  expect(swept.yap[0].embeds[0].description).toContain('Applications for Labo-h are now closed');
  expect(swept.yap[0].allowedMentions).toEqual({ parse: [] });
  expect(swept.edits).toHaveLength(1);
  expect(swept.edits[0][1].components[0].components[0]).toMatchObject({ label: 'Applications closed', disabled: true });

  expect(replies[0]).toContain('just closed');
  expect(replies[1]).toContain('closes by itself');
  expect(none.status).toBe('open');
  expect(none.ends_at).toBeTruthy();
  expect(edits[0][1].embeds[0].fields.map((f) => f.name)).toEqual(['Old', '⏰ Apply by']);
  expect(replies[2]).toContain("couldn't read");
});
