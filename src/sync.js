import { syncCampaignRoles } from './campaignRoles.js';
import { config, env } from './core/config.js';
import { setSync, supabase, upsertRows } from './core/db.js';
import { isStaffMember, logError } from './core/discord.js';
import { HOUR, sleep } from './core/format.js';

// Members: full snapshot every hour, plus live joins/leaves
export function memberRow(m) {
  return {
    discord_id: m.id,
    username: m.user.username,
    display_name: m.displayName,
    avatar_url: m.displayAvatarURL({ size: 64 }),
    joined_at: m.joinedAt ? m.joinedAt.toISOString() : null,
    left_at: null,
    is_bot: m.user.bot,
    is_staff: !!isStaffMember(m),
    is_verified: m.roles.cache.has(config.verifiedRoleId),
    updated_at: new Date().toISOString(),
  };
}
export async function syncMembers(guild) {
  const members = await guild.members.fetch();
  await upsertRows('discord_members', [...members.values()].map(memberRow), 'discord_id');
  const { data: stillIn, error } = await supabase.from('discord_members').select('discord_id').is('left_at', null);
  if (error) throw new Error(error.message);
  const gone = (stillIn || []).map((r) => r.discord_id).filter((id) => !members.has(id));
  for (let i = 0; i < gone.length; i += 200) {
    await supabase.from('discord_members').update({ left_at: new Date().toISOString() }).in('discord_id', gone.slice(i, i + 200));
  }
  return `${members.filter((m) => !m.user.bot).size} members`;
}
export function memberJoined(member) {
  if (!supabase || member.guild.id !== config.guildId) return;
  supabase.from('discord_members').upsert(memberRow(member), { onConflict: 'discord_id' })
    .then(({ error }) => { if (error) logError('member-join', error); }, (e) => logError('member-join', e));
}
export function memberLeft(member) {
  if (!supabase || member.guild.id !== config.guildId) return;
  supabase.from('discord_members').update({ left_at: new Date().toISOString() }).eq('discord_id', member.id)
    .then(({ error }) => { if (error) logError('member-leave', error); }, (e) => logError('member-leave', e));
}

// Growi: every call goes through one gate. Calls are spaced 2.1s apart and capped at 900 per rolling hour
// (Growi allows 1,000/hr and one call per 2s). Rate limits, server errors and timeouts back off and retry.
export const GROWI_URL = 'https://api.growi.io/mcp';
export const GROWI_HEADERS = () => ({ Authorization: `Bearer ${env.GROWI_API_KEY}`, 'User-Agent': 'miss-glow/1.0 (+skinfluence)' });
export const growiCalls = [];
export let growiLast = 0;
export async function growiFetch(url, init = {}) {
  for (let attempt = 0; ; attempt += 1) {
    for (;;) {
      const now = Date.now();
      while (growiCalls.length && growiCalls[0] < now - HOUR) growiCalls.shift();
      const wait = Math.max(growiLast + 2100 - now, growiCalls.length >= 900 ? growiCalls[0] + HOUR - now : 0);
      if (wait <= 0) break;
      await sleep(wait);
    }
    growiLast = Date.now();
    growiCalls.push(growiLast);
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120000) }).catch((err) => ({ status: 0, err }));
    if (res.status && res.status !== 429 && res.status < 500) return res;
    if (attempt >= 3) throw new Error(`Growi ${res.status || res.err?.message || 'unreachable'} after 4 tries`);
    const retryAfter = Number(res.headers?.get('retry-after')) * 1000;
    console.warn(`[stats] Growi ${res.status || 'timeout'}, retrying`);
    await sleep(retryAfter || [15, 60, 180][attempt] * 1000);
  }
}
export let growiSession = null;
export let growiId = 0;
export async function growiPost(body) {
  const headers = { ...GROWI_HEADERS(), 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (growiSession) headers['Mcp-Session-Id'] = growiSession;
  const res = await growiFetch(GROWI_URL, { method: 'POST', headers, body: JSON.stringify(body) });
  growiSession = res.headers.get('mcp-session-id') || growiSession;
  if (body.id === undefined) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(`Growi HTTP ${res.status}: ${text.slice(0, 200)}`);
  let msg = null;
  if (text.trim().startsWith('{')) msg = JSON.parse(text);
  else for (const line of text.split('\n')) if (line.startsWith('data:')) { try { const j = JSON.parse(line.slice(5)); if (j.id === body.id) msg = j; } catch {} }
  if (!msg) throw new Error('Growi: empty response');
  if (msg.error) throw new Error(`Growi: ${msg.error.message}`);
  return msg.result;
}
export async function growiCall(name, args) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if (!growiSession) {
        await growiPost({ jsonrpc: '2.0', id: ++growiId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'miss-glow', version: '1.0.0' } } });
        await growiPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
      }
      const r = await growiPost({ jsonrpc: '2.0', id: ++growiId, method: 'tools/call', params: { name, arguments: args } });
      if (r?.isError) throw new Error(`Growi ${name}: ${String(r.content?.[0]?.text || '').slice(0, 200)}`);
      return r?.structuredContent || JSON.parse(r?.content?.find((c) => c.type === 'text')?.text || '{}');
    } catch (err) {
      if (attempt >= 2) throw err;
      growiSession = null; // a fresh session fixes expired ones
      await sleep(10000);
    }
  }
}
// Walk every page of a Growi list tool, saving each page as it arrives
export async function growiEach(tool, args, listKey, save) {
  let total = 0;
  for (let page = 1; page <= 500; page += 1) {
    const d = await growiCall(tool, { ...args, per_page: 100, page });
    const items = d[listKey] || [];
    if (items.length) await save(items);
    total += items.length;
    if (!d.meta?.has_more) break;
  }
  return total;
}

// Growi roster: every creator with their Discord handle, campaigns and 30-day GMV.
// When TikTok hides the exact GMV, Growi sends 0 plus a band (e.g. "$5k-$25k"): we keep the band and use its
// low end. null means TikTok has no Shop data, so it stays null rather than becoming $0.
export function bandLow(band) {
  const m = String(band || '').match(/\$?\s*([\d.]+)\s*([kKmM]?)/);
  if (!m) return null;
  return Number(m[1]) * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1);
}
export async function syncGrowiCreators() {
  const { data: prev } = await supabase.from('growi_creators').select('user_id, gmv_30d_max');
  const maxSeen = new Map((prev || []).map((r) => [String(r.user_id), Number(r.gmv_30d_max) || 0]));
  const clean = (s) => (s ? String(s).replace(/^@/, '').toLowerCase() : null);
  const n = await growiEach('list_creator_performance', {}, 'creators', (creators) => upsertRows('growi_creators', creators.map((c) => {
    const cents = c.global_gmv_30d_cents;
    const band = c.global_gmv_range || null;
    const gmv = cents == null ? null : Number(cents) > 0 ? Number(cents) / 100 : band ? bandLow(band) : 0;
    return {
      user_id: c.user_id,
      name: c.creator_name || null,
      email: c.email ? String(c.email).toLowerCase() : null,
      tiktok_handle: clean(c.tiktok_handle),
      discord_handle: clean(c.discord_handle),
      campaigns: (c.campaigns || []).slice(0, 100),
      enrolled_count: (c.campaigns || []).filter((x) => ['active', 'completed', 'left', 'paused'].includes(x.enrollment_status)).length,
      gmv_30d: gmv,
      gmv_30d_range: band,
      gmv_30d_max: Math.max(gmv || 0, maxSeen.get(String(c.user_id)) || 0),
      updated_at: new Date().toISOString(),
    };
  }), 'user_id'));
  return `${n} creators`;
}

// Campaigns and the brand each one belongs to (brands are child orgs in Growi)
export async function syncGrowiCampaigns() {
  const org = await growiCall('get_organization', {});
  const brands = new Map((org.brands || []).map((b) => [b.id, String(b.name).trim()]));
  const n = await growiEach('list_campaigns', {}, 'campaigns', (campaigns) => upsertRows('growi_campaigns', campaigns.map((c) => ({
    id: c.id, name: c.name, brand: brands.get(c.organization_id) || null, status: c.status, updated_at: new Date().toISOString(),
  })), 'id'));
  return `${n} campaigns`;
}

// Jobs: each runs on its own cycle and fails on its own; a failed job retries at the next 15-minute check.
// Status lands in sync_state as job_<key>.
export const SYNC_JOBS = [
  { key: 'members', label: 'Discord members', hours: 1, run: (guild) => syncMembers(guild) },
  { key: 'creators', label: 'Growi creators & GMV', hours: 6, growi: true, run: syncGrowiCreators },
  { key: 'campaigns', label: 'Growi campaigns & brands', hours: 6, growi: true, run: syncGrowiCampaigns },
  { key: 'campaign_roles', label: 'Campaign roles', hours: 1, run: (guild) => syncCampaignRoles(guild) },
];
export let syncRunning = false;
export async function runSync(guild) {
  if (syncRunning) return;
  syncRunning = true;
  try {
    const { data } = await supabase.from('sync_state').select('key, value').like('key', 'job_%');
    const prev = Object.fromEntries((data || []).map((r) => [r.key, r.value]));
    for (const job of SYNC_JOBS) {
      if (job.growi && !env.GROWI_API_KEY) continue;
      const last = prev[`job_${job.key}`] || {};
      if (last.last_ok_at && Date.now() - Date.parse(last.last_ok_at) < job.hours * HOUR - 10 * 60 * 1000) continue;
      const t0 = Date.now();
      try {
        const result = await job.run(guild);
        await setSync(`job_${job.key}`, { label: job.label, hours: job.hours, ok: true, result, last_ok_at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000) });
        console.log(`[sync] ${job.label}: ${result}`);
      } catch (err) {
        await setSync(`job_${job.key}`, { ...last, label: job.label, hours: job.hours, ok: false, error: String(err.message).slice(0, 300), failed_at: new Date().toISOString() });
        logError('sync', err, { job: job.key });
      }
    }
  } finally {
    syncRunning = false;
  }
}
export function startCommunitySync(guild) {
  if (!supabase) return;
  setTimeout(() => runSync(guild).catch((e) => logError('sync', e)), 60 * 1000);
  setInterval(() => runSync(guild).catch((e) => logError('sync', e)), 15 * 60 * 1000);
  console.log('[sync] scheduled every 15 min');
}
