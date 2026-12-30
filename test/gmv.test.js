// FastMoss lookups, outage handling and card refresh. Runs in its own process because other tests mock these modules.
import { expect, test } from 'bun:test';

const script = `
import { mock } from 'bun:test';
const S = (p) => new URL('../src/' + p, 'file://${import.meta.dir}/').href;
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const db = { creator_accounts: [], creators: [{ discord_id: 'u1', discord_username: 'ana' }], growi_creators: [], deal_applications: [], sync: {} };
function from(table) {
  const tests = []; let patch = null; let one = false;
  const q = {
    select: () => q, order: () => q, limit: () => q,
    update: (p) => { patch = p; return q; },
    eq: (k, v) => { tests.push((r) => r[k] === v); return q; },
    in: (k, v) => { tests.push((r) => v.includes(r[k])); return q; },
    or: () => { if (table === 'creator_accounts') tests.push((r) => r.fm_status == null || (r.fm_status !== 'found' && r.fm_next_check_at <= new Date().toISOString())); return q; },
    maybeSingle: () => { one = true; return q; },
    then: (ok, no) => Promise.resolve().then(() => {
      const rows = db[table].filter((r) => tests.every((t) => t(r)));
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      return { data: one ? (rows[0] ? { ...rows[0] } : null) : rows.map((r) => ({ ...r })), error: null };
    }).then(ok, no),
  };
  return q;
}
mock.module(S('core/db.js'), () => ({ allRows: async () => [], upsertRows: async () => {}, getSync: async (k) => (db.sync[k] ? { value: db.sync[k] } : null), setSync: async (k, v) => { db.sync[k] = v; }, supabase: { from } }));
const fm = { down: false, gmv: 5000, calls: [] };
const client = await import(S('fastmoss/client.js'));
mock.module(S('fastmoss/client.js'), () => ({ ...client, fmCall: async (name) => {
  fm.calls.push(name);
  await Bun.sleep(5);
  if (fm.down) throw new Error("FastMoss tool error: SQLSTATE[42S02] Table doesn't exist");
  if (name === 'creator_product_list') return { list: [] };
  return { list: fm.gmv == null ? [] : [{ creator: { uid: '9', unique_id: 'ana', follower_count: 1200 }, commerce_summary: { day28_gmv: fm.gmv, total_gmv: 9000, video_avg_play_count: 300, engagement_rate_percent: 2 } }] };
} }));
const gmv = await import(S('fastmoss/gmv.js'));
const deals = await import(S('deals.js'));
const { EmbedBuilder } = await import('discord.js');
const account = (o = {}) => db.creator_accounts.push({ discord_id: 'u1', tiktok_handle: 'ana', is_primary: true, gmv_28d_fastmoss: null, fm_status: null, fm_checked_at: null, fm_next_check_at: null, fm_stats: null, ...o });
const look = (o) => gmv.lookupAccount('u1', 'ana', () => {}, o);
const out = await (async () => { \${BODY} })();
console.log('RESULT' + JSON.stringify(out));
process.exit(0);
`;

async function run(body) {
  const proc = Bun.spawn([process.execPath, '-e', script.replace('${BODY}', () => body)], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, FASTMOSS_API_KEY: 'k', DISCORD_TOKEN: 'x', CLIENT_ID: '1', GUILD_ID: '42', VERIFIED_ROLE_ID: '2', START_HERE_CHANNEL_ID: '3', TICKET_CATEGORY_ID: '4', ONBOARDING_CALL_URL: 'x' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const line = out.split('\n').find((l) => l.startsWith('RESULT'));
  if (!line) throw new Error(err || out);
  return JSON.parse(line.slice(6));
}

test('a saved answer under a day old is reused; older ones are looked up again', async () => {
  const r = await run(`
    account(); await look(); const first = fm.calls.length;
    const again = await look(); const second = fm.calls.length;
    db.creator_accounts[0].fm_checked_at = ago(25); client.fmCache.clear(); await look();
    return { first, second, third: fm.calls.length, again };`);
  expect([r.first, r.second, r.third]).toEqual([2, 2, 4]);
  expect(r.again.stats.gmv28).toBe(5000);
  expect(r.again.stats.row.creator.follower_count).toBe(1200);
});

test('applying to several deals at once shares one lookup', async () => {
  expect(await run('account(); await Promise.all([look(), look(), look()]); return fm.calls;')).toEqual(['creator_search', 'creator_product_list']);
});

test('accounts under $1,000 skip the product price check', async () => {
  expect(await run('fm.gmv = 999; account(); await look(); return fm.calls;')).toEqual(['creator_search']);
});

test('during an outage the card shows the last saved FastMoss number, then Growi, and keeps the saved data', async () => {
  const r = await run(`
    fm.down = true;
    account({ fm_status: 'found', gmv_28d_fastmoss: 24800, fm_checked_at: ago(48) });
    db.growi_creators.push({ tiktok_handle: 'ana', gmv_30d: 700 });
    const saved = await gmv.fmSummaryField([await look()], 'ana');
    const row = { ...db.creator_accounts[0] };
    db.creator_accounts[0].gmv_28d_fastmoss = null;
    return { saved, row, none: await gmv.fmSummaryField([await look()], 'ana') };`);
  expect(r.saved).toMatch(/^\*\*\$24\.8K\*\*\nFastMoss is down, last check <t:\d+:d>\. Rechecking\.$/);
  expect(r.row.fm_status).toBe('error');
  expect(r.row.gmv_28d_fastmoss).toBe(24800);
  expect(r.none).toBe('FastMoss is down, rechecking\nGrowi 30d estimate: **$700** (@ana)');
});

const card = `
  db.deal_applications.push({ id: 1, discord_id: 'u1', status: 'pending', submission_channel_id: 'c', submission_message_id: 'm', gmv_stale: true });
  const edits = [];
  const message = { embeds: [new EmbedBuilder().setTitle('New application').addFields({ name: 'Creator', value: '<@u1>' }, { name: 'TikTok', value: '[@ana](x)' }, { name: 'FastMoss 28d GMV', value: 'FastMoss was down. Rechecking automatically.' }, { name: 'Deal post', value: 'link' }).toJSON()], edit: async (e) => edits.push(e.embeds[0].toJSON()) };
  const guild = { channels: { fetch: async () => ({ messages: { fetch: async () => message } }) } };`;

test('a recovered lookup updates the posted card, even with the daily recheck budget used up', async () => {
  const r = await run(`${card}
    account({ fm_status: 'error', fm_next_check_at: ago(1) });
    db.sync.fm_recheck_budget = { day: new Date().toISOString().slice(0, 10), used: 99 };
    fm.down = true; await gmv.fmRecheckTick(); await deals.refreshStaleCards(guild); const during = edits.length;
    fm.down = false; db.creator_accounts[0].fm_next_check_at = ago(1); await gmv.fmRecheckTick(); await deals.refreshStaleCards(guild); await deals.refreshStaleCards(guild);
    return { during, edits, stale: db.deal_applications[0].gmv_stale, used: db.sync.fm_recheck_budget.used };`);
  expect(r.during).toBe(0);
  expect(r.edits).toHaveLength(1);
  expect(r.edits[0].title).toBe('New application');
  expect(r.edits[0].fields.map((f) => f.name)).toEqual(['Creator', 'TikTok', 'FastMoss 28d GMV', 'Followers', 'Avg views', 'Engagement', 'Deal post']);
  expect(r.edits[0].fields[2].value).toBe('**$5K**');
  expect(r.stale).toBe(false);
  expect(r.used).toBe(99);
});

test('a deleted card is dropped, other Discord errors are tried again', async () => {
  const go = (code) => run(`${card}
    account({ fm_status: 'found', gmv_28d_fastmoss: 10 });
    message.edit = async () => { throw Object.assign(new Error('x'), { code: ${code} }); };
    await deals.refreshStaleCards(guild); return db.deal_applications[0].gmv_stale;`);
  expect(await go(10008)).toBe(false);
  expect(await go(500)).toBe(true);
});
