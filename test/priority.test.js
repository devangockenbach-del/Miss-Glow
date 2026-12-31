// $30K+ alerts in #priority-creators. Runs in its own process because other tests mock these modules.
import { expect, test } from 'bun:test';

const script = `
import { mock } from 'bun:test';
const S = (p) => new URL('../src/' + p, 'file://${import.meta.dir}/').href;
const { accounts, growi = null, open = false, failFirst = false, since } = JSON.parse(process.env.CASE);
const db = {
  sync_state: [], creators: [{ discord_id: 'u1', discord_username: 'ana', full_name: 'Ana', contact_value: '+13055550123' }],
  creator_accounts: accounts.map((a, i) => ({ discord_id: 'u1', tiktok_handle: 'ana' + i, ...a })),
  growi_creators: growi == null ? [] : [{ tiktok_handle: 'ana0', gmv_30d: growi }],
};
const from = (table) => {
  const tests = []; let del = false; let one = false;
  const q = {
    select: () => q, order: () => q, or: () => q,
    eq: (k, v) => { tests.push((r) => r[k] === v); return q; },
    like: (k, v) => { tests.push((r) => r[k].startsWith(v.slice(0, -1))); return q; },
    delete: () => { del = true; return q; }, maybeSingle: () => { one = true; return q; },
    then: (ok, no) => Promise.resolve().then(() => {
      const hit = db[table].filter((r) => tests.every((t) => t(r)));
      if (del) db[table] = db[table].filter((r) => !hit.includes(r));
      return { data: one ? hit[0] || null : hit, error: null };
    }).then(ok, no),
  };
  return q;
};
mock.module(S('core/db.js'), () => ({ allRows: async () => [], upsertRows: async () => {}, getSync: async () => null, setSync: async (key, value) => { db.sync_state.push({ key, value }); }, supabase: { from } }));
const { checkPendingPriority, checkPriority, markPriorityPending } = await import(S('priority.js'));
const sent = [];
let fail = failFirst;
const guild = { id: '42', channels: { fetch: async (id) => ({ permissionsFor: () => ({ has: () => open }), send: async (m) => { if (fail) { fail = false; throw new Error('Missing Access'); } sent.push({ id, ...JSON.parse(JSON.stringify(m)) }); } }) } };
await checkPriority(guild, 'u1'); // not a new verification: nothing
const before = sent.length;
await markPriorityPending('u1');
if (since) db.sync_state[0].value.since = since;
await Promise.all([checkPriority(guild, 'u1'), checkPendingPriority(guild)]);
const first = sent.length;
const pending = db.sync_state.length;
Object.assign(db.creator_accounts[0], accounts[0].later || {});
await checkPendingPriority(guild);
await checkPendingPriority(guild);
console.log('RESULT' + JSON.stringify({ before, first, pending, sent, left: db.sync_state.length }));
process.exit(0);
`;

async function run(c) {
  const proc = Bun.spawn([process.execPath, '-e', script], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, CASE: JSON.stringify(c), DISCORD_TOKEN: 'x', CLIENT_ID: '1', GUILD_ID: '42', VERIFIED_ROLE_ID: '2', START_HERE_CHANNEL_ID: '3', TICKET_CATEGORY_ID: '4', ONBOARDING_CALL_URL: 'x' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const line = out.split('\n').find((l) => l.startsWith('RESULT'));
  if (!line) throw new Error(err || out);
  return JSON.parse(line.slice(6));
}
const found = (gmv) => ({ gmv_28d_fastmoss: gmv, fm_status: 'found' });

test('exactly $30K tags the community head once, in the right channel', async () => {
  const r = await run({ accounts: [found(30000)] });
  expect([r.before, r.sent.length, r.left]).toEqual([0, 1, 0]);
  expect(r.sent[0].id).toBe('1588318742998417538');
  expect(r.sent[0].content).toContain('<@1257438492863107136>');
  expect(r.sent[0].allowedMentions).toEqual({ users: ['1257438492863107136'] });
  expect(JSON.stringify(r.sent[0].embeds)).toContain('+13055550123');
});

test('under $30K sends nothing and is settled', async () => {
  const r = await run({ accounts: [found(29999)] });
  expect([r.sent.length, r.left]).toEqual([0, 0]);
});

test('several accounts count together', async () => {
  const r = await run({ accounts: [found(18000), found(14000)] });
  expect(JSON.stringify(r.sent[0].embeds)).toContain('$32,000');
});

test('a FastMoss outage delays the alert until the GMV comes in', async () => {
  const r = await run({ accounts: [{ gmv_28d_fastmoss: null, fm_status: 'error', later: found(45000) }] });
  expect([r.first, r.pending, r.sent.length, r.left]).toEqual([0, 1, 1, 0]);
});

test('a failed post is retried', async () => {
  const r = await run({ accounts: [found(50000)], failFirst: true });
  expect([r.sent.length, r.left]).toEqual([1, 0]);
});

test('Growi is used only when FastMoss does not track her', async () => {
  const none = { gmv_28d_fastmoss: null, fm_status: 'not_tracked' };
  const r = await run({ accounts: [none], growi: 40000 });
  expect(JSON.stringify(r.sent[0].embeds)).toContain('Growi estimate');
  expect((await run({ accounts: [found(5000)], growi: 40000 })).sent).toHaveLength(0);
});

test('phone stays out if members can see the channel; old pending checks expire', async () => {
  const r = await run({ accounts: [found(50000)], open: true });
  expect(JSON.stringify(r.sent[0])).not.toContain('+1305');
  const old = await run({ accounts: [{ gmv_28d_fastmoss: null, fm_status: 'error' }], since: '2026-01-01T00:00:00Z' });
  expect([old.sent.length, old.left]).toEqual([0, 0]);
});
