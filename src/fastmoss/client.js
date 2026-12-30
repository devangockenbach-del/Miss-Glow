import { env } from '../core/config.js';
import { getSync, setSync, supabase } from '../core/db.js';
import { sleep, todayKey } from '../core/format.js';

// ---------- FastMoss (MCP over HTTP) ----------
export const FM_URL = env.FASTMOSS_MCP_URL || 'https://mcp.fastmoss.com/mcp';
export const FM_HEADER = env.FASTMOSS_AUTH_HEADER || 'Authorization';
export const FM_USER_DAILY = Number(env.FASTMOSS_USER_DAILY_LIMIT || 5);
export const FM_GLOBAL_DAILY = Number(env.FASTMOSS_DAILY_CAP || 150);
export const BEAUTY_CATEGORY_ID = 14; // Beauty & Personal Care

export let fmSession = null;
export let fmReqId = 0;
export let fmReady = null;

export function fmHeaders() {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  h[FM_HEADER] = FM_HEADER.toLowerCase() === 'authorization' ? `Bearer ${env.FASTMOSS_API_KEY}` : env.FASTMOSS_API_KEY;
  if (fmSession) h['Mcp-Session-Id'] = fmSession;
  return h;
}

export async function fmPost(body) {
  const res = await fetch(FM_URL, { method: 'POST', headers: fmHeaders(), body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  const sid = res.headers.get('mcp-session-id');
  if (sid) fmSession = sid;
  if (body.id === undefined) return null; // notification
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`FastMoss HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  let msg = null;
  if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        const j = JSON.parse(line.slice(5).trim());
        if (j.id === body.id) msg = j;
      } catch {}
    }
  } else {
    msg = JSON.parse(text);
  }
  if (!msg) throw new Error('FastMoss: empty response');
  if (msg.error) throw new Error(`FastMoss error: ${msg.error.message}`);
  return msg.result;
}

// Called once at startup: restore today's usage, then open the FastMoss session
export async function fmConnect() {
  try {
    await loadUsage();
    fmReady = fmInit();
    const info = await fmReady;
    console.log(`[fastmoss] connected to ${info?.serverInfo?.name || 'FastMoss MCP'}`);
  } catch (err) {
    fmReady = null;
    console.error('[fastmoss] connection failed', err.message);
  }
}

export async function fmInit() {
  fmSession = null;
  const result = await fmPost({
    jsonrpc: '2.0', id: ++fmReqId, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'miss-glow', version: '1.0.0' } },
  });
  await fmPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return result;
}

export function fmParse(result) {
  if (result?.isError) throw new Error(`FastMoss tool error: ${String(result.content?.[0]?.text || '').slice(0, 300)}`);
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find((c) => c.type === 'text')?.text;
  try { return JSON.parse(text); } catch { return text; }
}

// FastMoss is flaky (522/502 bursts). Transient failures retry with backoff; the error is
// marked transient so callers can record "FastMoss was down" instead of "not found".
export function fmTransient(err) {
  return err?.status >= 500 || err?.status === 429 || err?.name === 'TimeoutError' || err?.name === 'AbortError'
    || /fetch failed|ECONNRESET|ETIMEDOUT|socket|network|empty response|Bad Gateway|Unable to connect|request facade failed|decode response failed/i.test(String(err?.message || ''));
}
export async function fmCall(name, args) {
  if (!env.FASTMOSS_API_KEY) throw new Error('FASTMOSS_API_KEY is not set');
  const call = () => fmPost({ jsonrpc: '2.0', id: ++fmReqId, method: 'tools/call', params: { name, arguments: args } });
  const delays = [0, 2000, 6000, 15000];
  let lastErr;
  for (const d of delays) {
    if (d) await sleep(d);
    try {
      if (!fmReady) fmReady = fmInit().catch((e) => { fmReady = null; throw e; });
      await fmReady;
      return fmParse(await call());
    } catch (err) {
      lastErr = err;
      if (err.status === 400 || err.status === 404) { fmReady = null; continue; } // session expired: reconnect
      if (fmTransient(err)) { fmReady = err.status === 429 ? fmReady : null; continue; }
      throw err;
    }
  }
  if (fmTransient(lastErr)) lastErr.transient = true;
  throw lastErr;
}

// Caching + daily limits (1 FastMoss credit per uncached lookup)
export const fmCache = new Map();
export async function cached(key, ttlHours, fn) {
  const hit = fmCache.get(key);
  if (hit && Date.now() - hit.at < ttlHours * 3600 * 1000) return { data: hit.data, fromCache: true };
  const data = await fn();
  fmCache.set(key, { at: Date.now(), data });
  return { data, fromCache: false };
}

export const usage = { day: '', global: 0, users: new Map() };
export function rollDay() {
  if (usage.day !== todayKey()) { usage.day = todayKey(); usage.global = 0; usage.users.clear(); }
  saveUsageSoon();
}
export let usageTimer = null;
export function saveUsageSoon() {
  if (usageTimer || !supabase) return;
  usageTimer = setTimeout(() => {
    usageTimer = null;
    setSync('fm_usage', { day: usage.day, global: usage.global, users: Object.fromEntries(usage.users) });
  }, 5000);
}
export async function loadUsage() {
  const v = supabase ? (await getSync('fm_usage').catch(() => null))?.value : null;
  if (v?.day === todayKey()) {
    usage.day = v.day; usage.global = Number(v.global) || 0;
    usage.users = new Map(Object.entries(v.users || {}).map(([k, n]) => [k, Number(n) || 0]));
    console.log(`[fastmoss] restored today's usage: ${usage.global} lookups`);
  }
}
export function quotaBlock(userId, isStaff) {
  rollDay();
  if (usage.global >= FM_GLOBAL_DAILY) return "The server hit today's data limit. Lookups reset at midnight UTC.";
  if (!isStaff && (usage.users.get(userId) || 0) >= FM_USER_DAILY) {
    return `You've used all ${FM_USER_DAILY} of your glow checks for today. They reset at midnight UTC.`;
  }
  return null;
}
export function spend(userId) {
  rollDay();
  usage.global += 1;
  usage.users.set(userId, (usage.users.get(userId) || 0) + 1);
  saveUsageSoon();
}
export function checksLeft(userId, isStaff) {
  if (isStaff) return 'Team access';
  rollDay();
  return `${Math.max(0, FM_USER_DAILY - (usage.users.get(userId) || 0))} glow checks left today`;
}
