// Runs the Pass button in its own process, since router.test.js mocks deals.js globally.
import { expect, test } from 'bun:test';

const script = `
import { mock } from 'bun:test';
const S = (p) => new URL('../src/' + p, 'file://${import.meta.dir}/').href;
const { mode } = JSON.parse(process.env.CASE);
const updates = [], dms = [], edits = [];
const rows = {
  deal_applications: { id: 'a1', deal_id: 'd1', discord_id: 'u1', status: 'pending' },
  brand_deals: { id: 'd1', title: '🚨 BANGER RETAINER CAMPAIGN: SACHEU 🚨', post_channel_id: '777' },
  creators: { full_name: 'Ana Lopez' },
};
mock.module(S('core/db.js'), () => ({ allRows: async () => [], getSync: async () => null, setSync: async () => {}, upsertRows: async () => {}, supabase: { from: (t) => ({
  select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: rows[t] }) }) }),
  update: (u) => ({ eq: async () => { updates.push(u); return {}; } }),
}) } }));
const { handleDecision } = await import(S('deals.js'));
const member = { displayName: 'ana', send: async (p) => { if (mode === 'closed') throw new Error('closed'); dms.push(p); } };
await handleDecision({
  user: { id: 's1' }, member: { roles: { cache: new Map([['staff', 1]]) }, permissions: { has: () => true } },
  deferUpdate: async () => {}, followUp: async (m) => { console.error(m); },
  guild: { members: { fetch: async () => { if (mode === 'left') throw new Error('gone'); return member; } } },
  message: { embeds: [{ title: 'x', fields: [] }], edit: async (e) => edits.push(e) },
}, 'pass', 'a1');
console.log('RESULT' + JSON.stringify({ updates, dms, edits }));
process.exit(0);
`;

async function pass(mode) {
  const proc = Bun.spawn([process.execPath, '-e', script], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, CASE: JSON.stringify({ mode }), DISCORD_TOKEN: 'x', CLIENT_ID: '1', GUILD_ID: '42', VERIFIED_ROLE_ID: '2', START_HERE_CHANNEL_ID: '3', TICKET_CATEGORY_ID: '4', ONBOARDING_CALL_URL: 'x', STAFF_ROLE_ID: 'staff' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const line = out.split('\n').find((l) => l.startsWith('RESULT'));
  if (!line) throw new Error(err || out);
  return JSON.parse(line.slice(6));
}

test('Pass sends one kind DM and marks the card', async () => {
  const r = await pass('open');
  expect(r.dms).toHaveLength(1);
  const { embeds: [embed], components: [row] } = r.dms[0];
  expect(embed.description).toStartWith('Hi Ana, thank you for applying to the **SACHEU** campaign.');
  expect(`${embed.title} ${embed.description}`).not.toMatch(/reject|unfortunately|not the right fit|babe/i);
  expect(row.components[0].url).toBe('https://discord.com/channels/42/777');
  expect(r.updates[0].status).toBe('passed');
  expect(JSON.stringify(r.edits)).toContain('Pass DM sent');
});

test('closed DMs and members who left still get marked passed', async () => {
  const closed = await pass('closed');
  expect(closed.updates[0].status).toBe('passed');
  expect(JSON.stringify(closed.edits)).toContain('Her DMs are closed');
  const left = await pass('left');
  expect(left.updates[0].status).toBe('passed');
  expect(JSON.stringify(left.edits)).toContain('no longer in the server');
});
