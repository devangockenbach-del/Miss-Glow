// Turns what the team types for a deal's end date into an exact moment in Eastern time.
const TZ = 'America/New_York';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_MS = 86400000;
const MAX_DAYS = 180;

const easternParts = (date) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
}).formatToParts(date).map((p) => [p.type, Number(p.value)]));

function easternToDate(year, month, day, hour, minute) {
  const wall = Date.UTC(year, month, day, hour, minute);
  const offset = (at) => { const p = easternParts(new Date(at)); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at; };
  const guess = wall - offset(wall);
  return new Date(wall - offset(guess));
}

// Returns { date } or { error }. No time given means 11:59 PM.
export function parseEndDate(text, now = new Date()) {
  let s = String(text || '').toLowerCase().replace(/[,@]/g, ' ').replace(/\b(at|on|by|et|est|edt)\b/g, ' ').trim();
  const take = (re) => { const m = s.match(re); if (m) s = s.replace(m[0], ' '); return m; };
  const bad = { error: "I couldn't read that end date. Try `Jan 8`, `Jan 8 6pm`, `1/8` or `Friday 5pm` (Eastern time)." };

  let year; let month; let day;
  let m = take(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (m) [year, month, day] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  else if ((m = take(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/))) {
    [month, day] = [Number(m[1]) - 1, Number(m[2])];
    if (m[3]) year = Number(m[3]) + (m[3].length === 2 ? 2000 : 0);
  } else if ((m = take(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!:|\s*[ap]m)(?:\s+(20\d{2})\b)?/))) {
    [month, day] = [MONTHS.indexOf(m[1]), Number(m[2])];
    if (m[3]) year = Number(m[3]);
  }

  let hour = 23; let minute = 59;
  if ((m = take(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/))) {
    if (Number(m[1]) < 1 || Number(m[1]) > 12) return bad;
    hour = (Number(m[1]) % 12) + (m[3] === 'pm' ? 12 : 0);
    minute = Number(m[2] || 0);
  } else if ((m = take(/\b(\d{1,2}):(\d{2})\b/))) [hour, minute] = [Number(m[1]), Number(m[2])];
  else if (take(/\b(noon)\b/)) [hour, minute] = [12, 0];
  if (hour > 23 || minute > 59) return bad;

  const today = easternParts(now);
  const weekday = take(/\b(sun|mon|tue|wed|thu|fri|sat)(?:day|s|sday|nesday|rs|rsday|urday)?\b/);
  const relative = take(/\b(today|tonight|tomorrow)\b/);
  if (s.trim()) return bad; // something was typed that we didn't understand

  if (day == null) {
    if (!weekday && !relative) return bad;
    let ahead = relative?.[1] === 'tomorrow' ? 1 : 0;
    if (weekday) {
      const dow = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
      ahead = (DAYS.indexOf(weekday[1]) - dow + 7) % 7;
      if (!ahead && easternToDate(today.year, today.month - 1, today.day, hour, minute) <= now) ahead = 7;
    }
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead));
    [year, month, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  }
  const real = (y) => { const d = new Date(Date.UTC(y, month, day)); return d.getUTCMonth() === month && d.getUTCDate() === day; };
  if (month < 0 || month > 11 || !real(year ?? 2028)) return bad;

  let date = easternToDate(year ?? today.year, month, day, hour, minute);
  if (year == null && date <= now) {
    const next = easternToDate(today.year + 1, month, day, hour, minute);
    if (next - now <= MAX_DAYS * DAY_MS) date = next; // "Jan 8" typed in December
  }
  if (date <= now) return { error: 'That end date has already passed. Pick one in the future (Eastern time).' };
  if (date - now > MAX_DAYS * DAY_MS) return { error: 'That end date is more than 6 months away. Double-check it.' };
  return { date };
}

// "Fri, Jan 8 at 11:59 PM ET"
export function formatEndDate(date) {
  const f = (o) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...o }).format(date).replace(/\u202f/g, ' ');
  return `${f({ weekday: 'short', month: 'short', day: 'numeric' })} at ${f({ hour: 'numeric', minute: '2-digit' })} ET`;
}
