import { EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { config, env } from './core/config.js';
import { getSync, setSync, supabase } from './core/db.js';
import { log } from './core/discord.js';
import { BEAUTY_CATEGORY_ID, fmCall } from './fastmoss/client.js';

// ---------- Weekly virals (Mondays 10am ET) ----------
// Every Monday at 10am New York time, posts the top 5 beauty videos on TikTok Shop by GMV in #weekly-virals with @here.
// Pool: US Beauty & Personal Care videos published in the last 14 days (top 50 by units sold, re-ranked by beauty GMV).
// A video is never featured twice within 30 days. History lives in public.weekly_virals.
// Test post (no @here, not saved to history): set sync_state 'virals_request' to {"status":"requested","channel_id":"..."}.
export const VIRALS_CHANNEL_ID = env.VIRALS_CHANNEL_ID || '1579248994713084104';
export const VIRALS_TZ = 'America/New_York';
export const VIRALS_HOUR = Number(env.VIRALS_HOUR || 10);
export const VIRALS_POOL_DAYS = 14;
export const VIRALS_REPEAT_DAYS = 30;
export const VIRALS_PAGES = 5;
export const VIRALS_MAX_TRIES = 6;
export const VIRALS_RANKS = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣'];
export let viralsRunning = false;

export const vCompact = (n) => {
  const x = Number(n) || 0;
  if (x >= 1e6) return `${Math.round(x / 1e5) / 10}M`;
  if (x >= 1e5) return `${Math.round(x / 1e3)}K`;
  if (x >= 1e3) return `${Math.round(x / 100) / 10}K`;
  return String(Math.round(x));
};
export const vClip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

export function viralsNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: VIRALS_TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { weekday: parts.weekday, hour: Number(parts.hour), date: `${parts.year}-${parts.month}-${parts.day}` };
}

// Short product name: drop the SEO tail after the first separator
export function viralsProductName(title) {
  const t = String(title || 'Beauty product').replace(/^\[[^\]]*\]\s*/g, '').replace(/^\[[^\]]*\]\s*/g, '');
  const promo = /^(holiday haul|black friday|cyber monday|christmas|sale|limited|gift)\b/i;
  const seg = t.split(/\s[-–|]\s|,|\s\|\s/).map((x) => x.trim()).find((x) => x && !promo.test(x)) || t;
  return vClip(seg, 60);
}

// Hook = the caption without hashtags/mentions
export function viralsHook(caption) {
  const t = String(caption || '').replace(/#[^\s#]+/g, '').replace(/@[^\s@]+/g, '').replace(/\s+/g, ' ').trim();
  return t ? vClip(t, 140) : null;
}

export async function pickWeeklyVirals() {
  const max = Math.floor(Date.now() / 1000);
  const min = max - VIRALS_POOL_DAYS * 86400;
  const pool = new Map();
  for (let page = 1; page <= VIRALS_PAGES; page += 1) {
    const r = await fmCall('video_search', {
      filter: { create_time_range: { min, max }, product_category_id: BEAUTY_CATEGORY_ID, region: 'US', is_ecommerce: true },
      orderby: [{ field: 'units_sold', order: 'desc' }],
      page, pagesize: 10,
    });
    const items = r?.videos?.items || r?.items || [];
    for (const v of items) {
      if (!v?.video_id || pool.has(v.video_id)) continue;
      const products = v.linked_products || [];
      const beauty = products.filter((p) => Number(p?.product?.category?.category_id) === BEAUTY_CATEGORY_ID);
      const gmv = beauty.length
        ? beauty.reduce((s, p) => s + (Number(p.commerce_metrics?.video_attributed_gmv) || 0), 0)
        : Number(v.commerce_metrics?.video_attributed_gmv) || 0;
      const units = beauty.length
        ? beauty.reduce((s, p) => s + (Number(p.commerce_metrics?.video_attributed_units_sold) || 0), 0)
        : Number(v.commerce_metrics?.video_attributed_units_sold) || 0;
      const top = [...beauty].sort((a, b) => (Number(b.commerce_metrics?.video_attributed_gmv) || 0) - (Number(a.commerce_metrics?.video_attributed_gmv) || 0))[0];
      pool.set(v.video_id, {
        video_id: String(v.video_id),
        video_url: v.video_url || `https://www.tiktok.com/@${v.creator?.creator_handle}/video/${v.video_id}`,
        cover_url: v.cover_url || null,
        caption: v.caption_text || '',
        handle: v.creator?.creator_handle || 'unknown',
        followers: Number(v.creator?.follower_count) || 0,
        plays: Number(v.engagement_metrics?.play_count) || 0,
        gmv, units,
        product: viralsProductName(top?.product?.title || products[0]?.product?.title),
      });
    }
    if (!items.length || items.length < 10) break;
  }
  const since = new Date(Date.now() - VIRALS_REPEAT_DAYS * 86400 * 1000).toISOString();
  const { data: recent, error } = await supabase.from('weekly_virals').select('video_id').eq('test', false).gte('posted_at', since);
  if (error) throw new Error(`weekly_virals read failed: ${error.message}`);
  const seen = new Set((recent || []).map((r) => String(r.video_id)));
  const picks = [...pool.values()].filter((v) => v.gmv > 0 && !seen.has(v.video_id)).sort((a, b) => b.gmv - a.gmv).slice(0, 5);
  return { picks, poolSize: pool.size, skipped: [...pool.keys()].filter((id) => seen.has(id)).length };
}

export function buildViralsEmbeds(picks, dateIso) {
  const label = new Date(`${dateIso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const header = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(`💖 Weekly Virals | Week of ${label}`)
    .setDescription(`The ${picks.length} beauty videos making the most money on TikTok Shop right now. Study the hook and the format, then make your own version.`);
  const cards = picks.map((v, i) => {
    const lines = [
      `[@${v.handle}](https://www.tiktok.com/@${v.handle}) · ${vCompact(v.followers)} followers · ${vCompact(v.plays)} views`,
      `🛒 ${vCompact(v.units)} sold`,
    ];
    const hook = viralsHook(v.caption);
    lines.push(hook ? `> "${hook}"` : '> *No caption. The video did all the talking.*');
    const e = new EmbedBuilder()
      .setColor(i === 0 ? config.colors.mocha : config.colors.mauve)
      .setTitle(vClip(`${VIRALS_RANKS[i]} $${vCompact(v.gmv)} | ${v.product}`, 250))
      .setURL(v.video_url)
      .setDescription(lines.join('\n'));
    if (v.cover_url) e.setThumbnail(v.cover_url);
    return e;
  });
  const tea = [];
  const smallest = [...picks].sort((a, b) => a.followers - b.followers)[0];
  if (smallest && smallest.followers < 100000) tea.push(`• Smallest account on the list: **@${smallest.handle}** with ${vCompact(smallest.followers)} followers. You don't need a big following 👀`);
  const counts = picks.reduce((m, v) => m.set(v.handle, (m.get(v.handle) || 0) + 1), new Map());
  const repeat = [...counts.entries()].find(([, c]) => c > 1);
  if (repeat) tea.push(`• **@${repeat[0]}** made the list ${repeat[1]} times. Test more than one hook on a winner 🔁`);
  const footer = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setDescription([tea.length ? `🎀 **What stands out**\n${tea.join('\n')}\n` : '', 'Post your version below 👇'].join('\n').trim())
    .setFooter({ text: 'GMV from beauty products in each video, US TikTok Shop · Data via FastMoss' });
  return [header, ...cards, footer];
}

export async function postWeeklyVirals(guild, { channelId, ping, record }) {
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) throw new Error(`virals channel ${channelId} not found or not a text channel`);
  const perms = channel.permissionsFor(guild.members.me);
  if (!perms?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) throw new Error('Miss Glow needs View Channel, Send Messages and Embed Links in the virals channel');
  if (ping && !perms.has(P.MentionEveryone)) console.warn('[virals] missing Mention @everyone permission, so @here will not ping');
  const { picks, poolSize, skipped } = await pickWeeklyVirals();
  if (!picks.length) throw new Error(`no eligible videos (pool ${poolSize}, ${skipped} already featured)`);
  const date = viralsNow().date;
  const msg = await channel.send({
    content: ping ? '@here' : '🧪 Test post (no ping, not saved)',
    embeds: buildViralsEmbeds(picks, date),
    allowedMentions: { parse: ping ? ['everyone'] : [] },
  });
  if (record) {
    const rows = picks.map((v, i) => ({
      video_id: v.video_id, week_date: date, rank: i + 1, gmv: v.gmv, units: v.units,
      creator_handle: v.handle, product_title: v.product, video_url: v.video_url, message_id: msg.id, test: false,
    }));
    const { error } = await supabase.from('weekly_virals').insert(rows);
    if (error) console.error('[virals] could not save history', error.message);
  }
  return { msg, picks, poolSize, skipped };
}

export async function viralsTick(guild) {
  if (viralsRunning || !supabase || !env.FASTMOSS_API_KEY) return;
  viralsRunning = true;
  try {
    const req = (await getSync('virals_request'))?.value;
    if (req?.status === 'requested') {
      const channelId = req.channel_id || config.logChannelId;
      try {
        const r = await postWeeklyVirals(guild, { channelId, ping: false, record: false });
        await setSync('virals_request', { ...req, status: 'done', at: new Date().toISOString(), picks: r.picks.map((v) => v.video_id), pool: r.poolSize });
        console.log(`[virals] test posted to ${channelId}`);
      } catch (err) {
        await setSync('virals_request', { ...req, status: 'failed', at: new Date().toISOString(), error: String(err.message).slice(0, 300) });
        console.error('[virals] test failed', err.message);
      }
      return;
    }
    const now = viralsNow();
    if (now.weekday !== 'Mon' || now.hour < VIRALS_HOUR) return;
    const last = (await getSync('virals_last'))?.value || {};
    if (last.date === now.date && (last.ok || (last.attempts || 0) >= VIRALS_MAX_TRIES)) return;
    const attempts = last.date === now.date ? (last.attempts || 0) + 1 : 1;
    try {
      const r = await postWeeklyVirals(guild, { channelId: VIRALS_CHANNEL_ID, ping: true, record: true });
      await setSync('virals_last', { date: now.date, ok: true, attempts, message_id: r.msg.id, posted_at: new Date().toISOString(), picks: r.picks.map((v) => v.video_id), pool: r.poolSize, skipped: r.skipped });
      console.log(`[virals] posted ${r.picks.length} videos (pool ${r.poolSize}, ${r.skipped} repeats skipped)`);
      await log(guild, { content: `💖 Weekly Virals posted in <#${VIRALS_CHANNEL_ID}> (${r.picks.length} videos, ${r.skipped} repeats skipped).`, allowedMentions: { parse: [] } });
    } catch (err) {
      await setSync('virals_last', { date: now.date, ok: false, attempts, error: String(err.message).slice(0, 300), failed_at: new Date().toISOString() });
      console.error(`[virals] attempt ${attempts} failed`, err.message);
      if (attempts >= VIRALS_MAX_TRIES) {
        await log(guild, { content: `⚠️ Weekly Virals failed ${attempts} times today and gave up: ${String(err.message).slice(0, 300)}`, allowedMentions: { parse: [] } });
      }
    }
  } finally {
    viralsRunning = false;
  }
}

export function startWeeklyVirals(guild) {
  if (!supabase) return;
  setTimeout(() => viralsTick(guild).catch((e) => console.error('[virals] tick failed', e.message)), 90 * 1000);
  setInterval(() => viralsTick(guild).catch((e) => console.error('[virals] tick failed', e.message)), 5 * 60 * 1000);
  console.log(`[virals] scheduled Mondays ${VIRALS_HOUR}:00 ${VIRALS_TZ} in ${VIRALS_CHANNEL_ID}`);
}
