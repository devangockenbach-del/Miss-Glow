// The phone number ask says why it's worth sharing. Own process, since other tests mock these modules.
import { expect, test } from 'bun:test';

const script = `
const v = await import('${import.meta.dir}/../src/verify.js');
const { client } = await import('${import.meta.dir}/../src/core/discord.js');
client.user = { id: 'bot' };
const edits = [];
const msg = (description, customId = 'verify:start') => ({ author: { id: 'bot' }, embeds: [{ description }], components: [{ components: [{ customId }] }], edit: async (p) => edits.push(p) });
const current = v.buildStartHereMessage().embeds[0].toJSON().description;
const run = async (...m) => { edits.length = 0; await v.refreshStartHerePanel({ channels: { fetch: async () => ({ messages: { fetch: async () => new Map(m.map((x, i) => [i, x])) } }) } }); return edits.length; };
console.log('RESULT' + JSON.stringify({ current, modal: v.verifyModal({ name: 'Ana' }).toJSON(), old: await run(msg('old copy')), same: await run(msg(current)), other: await run(msg('x', 'ticket:open')) }));
process.exit(0);
`;

test('form and #start-here explain the phone number; an outdated panel is edited once', async () => {
  const proc = Bun.spawn([process.execPath, '-e', script], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, DISCORD_TOKEN: 'x', CLIENT_ID: '1', GUILD_ID: '42', VERIFIED_ROLE_ID: '2', START_HERE_CHANNEL_ID: '3', TICKET_CATEGORY_ID: '4', ONBOARDING_CALL_URL: 'x', SUPABASE_URL: '', SUPABASE_SERVICE_KEY: '' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const line = out.split('\n').find((l) => l.startsWith('RESULT'));
  if (!line) throw new Error(err || out);
  const r = JSON.parse(line.slice(6));
  const fields = r.modal.components;
  expect(fields.map((f) => f.component.custom_id)).toEqual(['name', 'handles', 'phone']);
  expect(fields.map((f) => f.component.required)).toEqual([true, true, false]);
  expect(fields[0].component.value).toBe('Ana');
  for (const f of fields) { // Discord's limits
    expect(f.label.length).toBeLessThanOrEqual(45);
    expect((f.description || '').length).toBeLessThanOrEqual(100);
  }
  expect(fields[2].label).toContain('1:1 brand matchmaking');
  expect(r.current).toContain('1:1 brand matchmaking');
  expect([r.old, r.same, r.other]).toEqual([1, 0, 0]);
});
