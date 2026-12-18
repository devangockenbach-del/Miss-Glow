

// ---------- Validation ----------
export function parseHandle(input) {
  let s = String(input || '').trim();
  const fromUrl = s.match(/tiktok\.com\/@([\w.]+)/i);
  if (fromUrl) s = fromUrl[1];
  s = s.replace(/^@+/, '');
  if (!/^[a-zA-Z0-9._]{2,24}$/.test(s)) return { ok: false };
  return { ok: true, value: s.toLowerCase() };
}
// One or more handles separated by commas, spaces or new lines. First one = main account.
export function parseHandles(input) {
  const parts = String(input || '').split(/[\s,;|]+/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length || parts.length > 15) return { ok: false };
  const handles = [];
  for (const part of parts) {
    const r = parseHandle(part);
    if (!r.ok) return { ok: false };
    if (!handles.includes(r.value)) handles.push(r.value);
  }
  return { ok: true, value: handles };
}
export function parseGmv(input) {
  const s = String(input || '').toLowerCase().replace(/[$,\s]/g, '').replace(/usd$/, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!m) return { ok: false };
  const mult = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1;
  return { ok: true, value: Math.round(parseFloat(m[1]) * mult) };
}
export function parseName(input) {
  const s = String(input || '').trim().replace(/\s+/g, ' ');
  const first = s.split(' ')[0] || '';
  if (first.length < 1 || first.length > 40 || /[0-9@#<>]/.test(first)) return { ok: false };
  return { ok: true, value: first };
}
export function parsePhone(input) {
  const s = String(input || '').trim();
  if (!s || /^(skip|no|none|nope|n\/a|na|pass)$/i.test(s)) return { ok: true, value: null };
  if (/[a-z]/i.test(s)) return { ok: false };
  let digits = s.replace(/\D/g, '');
  if (digits.length === 10) digits = `1${digits}`;
  if (digits.length < 11 || digits.length > 15) return { ok: false };
  return { ok: true, value: `+${digits}` };
}

export const QUESTIONS = [
  { key: 'name', parse: parseName,
    prompt: "First up: what's your **first name**? 🎀",
    error: 'Just your first name is perfect 💕' },
  { key: 'handles', parse: parseHandles,
    prompt: "Thanks! Now what's your **TikTok Shop handle**? (like @glowwithjess) 🎀\nGot more than one account? List them all, separated by commas. Put your main one first 👑",
    error: "Hmm, one of those doesn't look like a TikTok handle. Try again like **@main, @backup**" },
  { key: 'phone', parse: parsePhone,
    prompt: "Last one, I promise! Drop your **phone number** if you'd like us to reach out personally when a brand deal fits you 📱\nTotally optional, just type **skip** if you'd rather not. No mass texts, ever 🔒",
    error: "That doesn't look like a valid phone number. Include your area code, or type **skip** 💕" },
];
