import { env } from '../core/config.js';
import { getSync, setSync, supabase } from '../core/db.js';
import { sleep, todayKey, ts, usd } from '../core/format.js';
import { getAccounts } from '../creators/accounts.js';
import { cached, fmCache, fmCall } from './client.js';

// Saves a successful lookup. fm_stats keeps the few fields staff cards show, so a repeat lookup within
// a day needs no FastMoss call. It stays empty when the price check failed, so the next lookup runs again.
export async function saveFastmossGmv(discordId, stats, handle) {
  if (!supabase) return;
  const { creator: c = {}, commerce_summary: cs = {} } = stats.row || {};
  await supabase.from('creator_accounts').update({
    gmv_28d_fastmoss: stats.gmv28, fm_status: 'found', fm_checked_at: new Date().toISOString(), fm_next_check_at: null, fm_error: null,
    fm_stats: stats.partial ? null : {
      row: {
        creator: { uid: c.uid, unique_id: c.unique_id, follower_count: c.follower_count, avatar: c.avatar },
        commerce_summary: { video_avg_play_count: cs.video_avg_play_count, engagement_rate_percent: cs.engagement_rate_percent },
      },
      glitchGmv: stats.glitchGmv,
    },
    ...(c.uid ? { fm_uid: String(c.uid) } : {}),
  }).eq('tiktok_handle', handle);
  await recomputeCreatorGmv(discordId, stats.gmv28);
}
export async function recomputeCreatorGmv(discordId, fallback = null) {
  const accounts = await getAccounts(discordId);
  const found = accounts.filter((a) => a.gmv_28d_fastmoss != null);
  const value = accounts.length ? (found.length ? found.reduce((sum, a) => sum + Number(a.gmv_28d_fastmoss), 0) : null) : fallback;
  await supabase.from('creators').update({ gmv_30d_fastmoss: value }).eq('discord_id', discordId);
}

// ---------- FastMoss lookups with a recorded outcome ----------
// Every account ends up found / not_tracked / error, so staff never see a bare "Not found".
// Errors are rechecked every 15 min, untracked accounts monthly (new accounts get indexed over time).
// FastMoss updates daily, so an answer under a day old is reused instead of paying for another call.
export const FM_RECHECK = { error: 15 * 60 * 1000, not_tracked: 30 * 24 * 3600 * 1000 };
export const FM_REUSE = 24 * 3600 * 1000;

// What the database knows about an account, in the same shape as a live lookup.
// On an error, stats still holds the last saved GMV if there is one. fm_checked_at is the last time FastMoss answered.
export function savedResult(acct) {
  const stats = acct.gmv_28d_fastmoss == null ? null
    : { row: {}, glitchGmv: 0, ...acct.fm_stats, gmv28: Number(acct.gmv_28d_fastmoss) };
  const suggestion = acct.fm_suggestion && acct.fm_suggestion !== '-' ? acct.fm_suggestion : null;
  return { handle: acct.tiktok_handle, status: acct.fm_status, stats, suggestion, checkedAt: acct.fm_checked_at || null };
}
function reusable(acct) {
  if (!acct?.fm_checked_at || Date.now() - Date.parse(acct.fm_checked_at) > FM_REUSE) return false;
  return acct.fm_status === 'not_tracked' || (acct.gmv_28d_fastmoss != null && !!acct.fm_stats);
}

// Someone applying to several deals at once shares one lookup
const inFlight = new Map();
export function lookupAccount(discordId, handle, onSpend, opts = {}) {
  if (inFlight.has(handle)) return inFlight.get(handle);
  const p = runLookup(discordId, handle, onSpend, opts).finally(() => inFlight.delete(handle));
  inFlight.set(handle, p);
  return p;
}
async function runLookup(discordId, handle, onSpend, { fresh = false, suggest = false } = {}) {
  const { data: acct } = supabase
    ? await supabase.from('creator_accounts').select('*').eq('tiktok_handle', handle).maybeSingle()
    : { data: null };
  if (!fresh && reusable(acct)) return { ...savedResult(acct), ...(acct.fm_status === 'error' ? { status: 'found' } : {}) };
  if (fresh) { fmCache.delete(`creator:${handle}`); fmCache.delete(`creatorproducts:${handle}`); }
  const now = Date.now();
  try {
    let stats = await getCreatorStats(handle, onSpend, acct?.fm_uid || null);
    if (!stats && acct?.fm_uid) { // uid lookup came back empty: fall back to the handle
      fmCache.delete(`creator:${handle}`);
      stats = await getCreatorStats(handle, onSpend);
    }
    if (stats) {
      await saveFastmossGmv(discordId, stats, handle);
      return { handle, status: 'found', stats };
    }
    let suggestion = acct?.fm_suggestion || null;
    if (suggest && !suggestion) {
      suggestion = await suggestFastmoss(handle, onSpend).catch(() => null);
    }
    if (supabase) {
      await supabase.from('creator_accounts').update({
        fm_status: 'not_tracked', gmv_28d_fastmoss: null, fm_stats: null, fm_checked_at: new Date(now).toISOString(),
        fm_next_check_at: new Date(now + FM_RECHECK.not_tracked).toISOString(), fm_error: null,
        ...(suggestion ? { fm_suggestion: suggestion } : {}),
      }).eq('tiktok_handle', handle);
      await recomputeCreatorGmv(discordId);
    }
    return { handle, status: 'not_tracked', suggestion: suggestion && suggestion !== '-' ? suggestion : null };
  } catch (err) {
    console.error('[fastmoss] lookup failed', handle, err.message);
    if (supabase) {
      await supabase.from('creator_accounts').update({
        fm_status: 'error', fm_error: String(err.message || '').slice(0, 300),
        fm_next_check_at: new Date(now + FM_RECHECK.error).toISOString(),
      }).eq('tiktok_handle', handle).then(() => {}, () => {});
    }
    return { ...(acct ? savedResult(acct) : { stats: null }), handle, status: 'error', error: err.message };
  }
}

// Staff-only hint when FastMoss has no exact match: a keyword search on the handle minus
// suffixes like "shops"/"ugc"/digits (e.g. @laneyruthshops -> @laneyruthh). Never auto-linked.
export async function suggestFastmoss(handle, onSpend) {
  let base = handle.toLowerCase();
  for (let i = 0; i < 3; i++) base = base.replace(/[._\d]+$/, '').replace(/(shops?|ugc|tts|finds|backup|official|creates|creator|content|beauty)$/, '');
  base = base.replace(/[._]+/g, ' ').trim();
  if (base.length < 4) return '-';
  const res = await fmCall('creator_search', { keywords: base, filter: { region: 'US' }, pagesize: 3 });
  onSpend();
  const ids = (res?.list || []).map((r) => r.creator?.unique_id).filter((u) => u && u !== handle);
  return ids.length ? ids.slice(0, 3).join(',') : '-';
}

// Growi's 30d TikTok Shop GMV, used when FastMoss has nothing. Only covers creators in Growi.
export async function growiGmvFor(handles, discordUsername) {
  if (!supabase) return null;
  const ors = handles.map((h) => `tiktok_handle.eq."${h}"`);
  if (discordUsername) ors.push(`discord_handle.eq."${String(discordUsername).toLowerCase()}"`);
  const { data } = await supabase.from('growi_creators').select('tiktok_handle, gmv_30d').or(ors.join(','));
  const rows = (data || []).filter((r) => r.gmv_30d != null);
  if (!rows.length) return null;
  return rows.reduce((best, r) => (Number(r.gmv_30d) > Number(best.gmv_30d) ? r : best));
}

// One line per account for staff embeds
const lastCheck = (r) => (r.checkedAt ? `last check ${ts(r.checkedAt, 'd')}` : 'older check');
export function fmAccountLabel(r) {
  if (r.stats) return `${usd(r.stats.gmv28)}${r.status === 'error' ? ` (${lastCheck(r)})` : ''}`;
  if (r.status === 'error') return 'FastMoss is down, rechecking';
  if (r.status === 'not_tracked') return `not tracked by FastMoss${r.suggestion ? ` (maybe ${r.suggestion.split(',').map((u) => `@${u}`).join(', ')}?)` : ''}`;
  return 'not checked yet';
}
// The FastMoss GMV field for staff embeds: live or saved FastMoss number first, Growi only when FastMoss has none
export async function fmSummaryField(results, discordUsername) {
  const known = results.filter((r) => r.stats);
  const glitch = known.reduce((s, r) => s + (r.stats.glitchGmv || 0), 0);
  const old = known.filter((r) => r.status === 'error');
  const lines = [];
  if (known.length) lines.push(`**${usd(known.reduce((s, r) => s + (r.stats.gmv28 || 0), 0))}**${results.length > 1 ? ' (all accounts)' : ''}`);
  else if (results.some((r) => r.status === 'error')) lines.push('FastMoss is down, rechecking');
  else lines.push('Not tracked by FastMoss');
  if (results.length > 1) {
    for (const r of results) lines.push(`@${r.handle}: ${fmAccountLabel(r)}`);
  } else if (old.length) {
    lines.push(`FastMoss is down, ${lastCheck(old[0])}. Rechecking.`);
  } else if (results[0]?.suggestion && !known.length) {
    lines.push(`Maybe ${results[0].suggestion.split(',').map((u) => `@${u}`).join(', ')}? (check before linking)`);
  }
  if (glitch > 0) lines.push(`${usd(glitch)} placeholder-price GMV removed`);
  if (!known.length) {
    const g = await growiGmvFor(results.map((r) => r.handle), discordUsername).catch(() => null);
    if (g) lines.push(`Growi 30d estimate: **${usd(g.gmv_30d)}** (@${g.tiktok_handle})`);
  }
  return [...new Set(lines)].join('\n').slice(0, 1024);
}

// FastMoss counts every sale at the listed price, so a placeholder price (e.g. a $3,000
// pre-launch listing) inflates GMV. Beauty products at $1,000+ are treated as placeholders.
export function isPlaceholderPrice(price, categoryId, rating) {
  const p = Number(price) || 0;
  return p >= 1000 && (categoryId === 14 || !rating);
}

// Creator stats with placeholder-price GMV removed. Shared by /gmv-stats and deal applications.
export async function getCreatorStats(handle, onSpend, uid = null) {
  const search = await cached(`creator:${handle}`, 6, () =>
    fmCall('creator_search', { filter: uid ? { uid } : { unique_id: handle, region: 'US' }, pagesize: 1 }),
  );
  if (!search.fromCache) onSpend();
  const row = search.data?.list?.[0];
  if (!row) return null;

  // A $1,000+ product can't be behind a total under $1,000, so small accounts skip the second call
  let glitchGmv = 0;
  let partial = false;
  if ((row.commerce_summary?.day28_gmv || 0) >= 1000 && row.creator?.uid) {
    try {
      const products = await cached(`creatorproducts:${handle}`, 6, () =>
        fmCall('creator_product_list', {
          filter: { uid: row.creator.uid, time_range_days: '28' },
          orderby: [{ field: 'gmv', order: 'desc' }],
          pagesize: 10,
        }),
      );
      if (!products.fromCache) onSpend();
      for (const prod of products.data?.list || []) {
        if (isPlaceholderPrice(prod.floor_price, prod.category_id_l1, prod.product_rating)) glitchGmv += Number(prod.gmv) || 0;
      }
    } catch (err) {
      partial = true;
      console.error('[fastmoss] product check failed', err.message);
    }
  }
  const cs = row.commerce_summary || {};
  return {
    row,
    glitchGmv,
    partial,
    gmv28: Math.max(0, (cs.day28_gmv || 0) - glitchGmv),
    lifetimeGmv: Math.max(0, (cs.total_gmv || 0) - glitchGmv),
  };
}

// ---------- FastMoss background recheck ----------
// Works through accounts that were never checked, hit a FastMoss error, or are due a recheck.
// Order: errors first, then never-checked (newest first), then untracked. Errors always get rechecked;
// the rest is credit-capped per day (FASTMOSS_RECHECK_DAILY, default 20), plus a one-time backfill allowance
// in sync_state 'fm_backfill' (default 300) for accounts never checked. Found accounts aren't refreshed here:
// deal applications, /gmv-stats and the creator card's Refresh button pull them live.
export const FM_RECHECK_DAILY = Number(env.FASTMOSS_RECHECK_DAILY || 20);
export let fmRecheckRunning = false;
export async function fmRecheckTick() {
  if (!supabase || !env.FASTMOSS_API_KEY || fmRecheckRunning) return;
  fmRecheckRunning = true;
  try {
    const nowIso = new Date().toISOString();
    const { data: due } = await supabase.from('creator_accounts')
      .select('discord_id, tiktok_handle, fm_status, added_at')
      .or(`fm_status.is.null,and(fm_status.neq.found,fm_next_check_at.lte."${nowIso}")`)
      .limit(500);
    if (!due?.length) return;
    const day = todayKey();
    const budget = (await getSync('fm_recheck_budget'))?.value;
    let used = budget?.day === day ? Number(budget.used) || 0 : 0;
    const backfillRow = (await getSync('fm_backfill'))?.value;
    let backfill = backfillRow ? Number(backfillRow.remaining) || 0 : 300;
    const rank = (a) => (a.fm_status === 'error' ? 0 : a.fm_status == null ? 1 : 2);
    const queue = due.sort((a, b) => rank(a) - rank(b) || String(b.added_at).localeCompare(String(a.added_at))).slice(0, 12);
    let done = 0;
    for (const a of queue) {
      const fromBackfill = a.fm_status == null && backfill > 0;
      const free = a.fm_status === 'error'; // failed lookups never wait on the daily budget
      if (!free && !fromBackfill && used >= FM_RECHECK_DAILY) break;
      let spent = 0;
      const r = await lookupAccount(a.discord_id, a.tiktok_handle, () => { spent += 1; }, { fresh: true });
      if (fromBackfill) backfill = Math.max(0, backfill - spent); else if (!free) used += spent;
      done += 1;
      if (r.status === 'error') break; // FastMoss is down: stop and try next tick
      await sleep(2000);
    }
    if (!done) return;
    await setSync('fm_recheck_budget', { day, used });
    await setSync('fm_backfill', { remaining: backfill });
    console.log(`[fastmoss] recheck: ${done} account(s), ${used}/${FM_RECHECK_DAILY} daily credits, backfill left ${backfill}`);
  } catch (err) {
    console.error('[fastmoss] recheck failed', err.message);
  } finally {
    fmRecheckRunning = false;
  }
}
