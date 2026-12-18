

export const money = (n) => `$${Number(n).toLocaleString('en-US')}`;
export const todayKey = () => new Date().toISOString().slice(0, 10);

// Formatting helpers
export const compact = (n) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0);
export const usd = (n) => `$${compact(n)}`;
export const pct = (n) => `${Number(n || 0) > 0 ? '+' : ''}${Number(n || 0).toFixed(1)}%`;
export const trunc = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));

export function lastCompletedWeek() {
  const d = new Date(Date.now() - 7 * 86400000);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
export function lastCompletedMonth() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}
export const ts = (d, style = 'D') => (d ? `<t:${Math.floor(new Date(d).getTime() / 1000)}:${style}>` : '—');

// ---------- /export ----------
export const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// ---------- Nudges: people who stall ----------
export const HOUR = 3600 * 1000;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // minutes on stage that count as attended
export const unixTs = (d) => Math.floor(new Date(d).getTime() / 1000);
