// Miss Glow: Skinfluence Discord bot. Deployed by Railway from GitHub (devangockenbach-del/Miss-Glow).
import {
  ActionRowBuilder, ApplicationCommandType, ButtonBuilder, ButtonStyle, ChannelType, Client, ContextMenuCommandBuilder, EmbedBuilder, Events,
  GatewayIntentBits, MessageFlags, ModalBuilder, Partials, PermissionFlagsBits as P, REST, Routes,
  SlashCommandBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { createClient } from '@supabase/supabase-js';

// ---------- Config ----------
const env = Bun.env;
const REQUIRED = [
  'DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID', 'VERIFIED_ROLE_ID',
  'START_HERE_CHANNEL_ID', 'TICKET_CATEGORY_ID', 'ONBOARDING_CALL_URL',
];
const missing = REQUIRED.filter((k) => !env[k]);
if (missing.length) {
  console.error(`[config] Miss Glow can't start yet. Missing variables: ${missing.join(', ')}`);
  process.exit(1);
}

const config = {
  token: env.DISCORD_TOKEN,
  clientId: env.CLIENT_ID,
  guildId: env.GUILD_ID,
  verifiedRoleId: env.VERIFIED_ROLE_ID,
  startHereChannelId: env.START_HERE_CHANNEL_ID,
  ticketCategoryId: env.TICKET_CATEGORY_ID,
  onboardingCallUrl: 'https://discord.com/events/1560417574964170783/1579623296838803666',
  staffRoleId: env.STAFF_ROLE_ID || null,
  logChannelId: env.LOG_CHANNEL_ID || null,
  ticketDeleteMinutes: Number(env.TICKET_DELETE_MINUTES || 15),
  colors: { mocha: 0x8b5e56, mauve: 0xd4a5b4 },
  // Shown wherever we ask for a phone number
  privacyText: "Your info stays with the Glow Team 🔒 No mass texts, ever. We'll only reach out personally when an opportunity fits you.",
};

const EPHEMERAL = MessageFlags.Ephemeral;
const OOPS = 'Something went wrong on my end. Our team will help you shortly 💕';

// ---------- Database ----------
const supabase =
  env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY
    ? createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } })
    : null;
if (!supabase) console.warn('[db] Supabase not configured. Answers will only go to the log channel.');

async function saveCreator(member, answers) {
  if (!supabase) return;
  const now = new Date().toISOString();
  const { error } = await supabase.from('creators').upsert(
    {
      discord_id: member.id,
      discord_username: member.user.username,
      full_name: answers.name,
      tiktok_handle: answers.handles[0],
      contact_type: answers.phone ? 'phone' : null,
      contact_value: answers.phone || null,
      verified_at: now,
    },
    { onConflict: 'discord_id' },
  );
  if (error) throw error;
  const rows = answers.handles.map((h, i) => ({ discord_id: member.id, tiktok_handle: h, is_primary: i === 0 }));
  const { error: accErr } = await supabase.from('creator_accounts').upsert(rows, { onConflict: 'tiktok_handle' });
  if (accErr) throw accErr;
}

// ---------- Connected TikTok accounts ----------
async function getAccounts(discordId) {
  if (!supabase) return [];
  const { data, error } = await supabase.from('creator_accounts').select('*').eq('discord_id', discordId)
    .order('is_primary', { ascending: false }).order('added_at', { ascending: true });
  if (error) throw error;
  return data || [];
}
// Returns the handles already connected to a DIFFERENT member
async function takenHandles(handles, discordId) {
  if (!supabase || !handles.length) return [];
  const { data, error } = await supabase.from('creator_accounts').select('tiktok_handle,discord_id').in('tiktok_handle', handles);
  if (error) throw error;
  return (data || []).filter((r) => r.discord_id !== discordId).map((r) => r.tiktok_handle);
}
async function setPrimary(discordId, handle) {
  await supabase.from('creator_accounts').update({ is_primary: false }).eq('discord_id', discordId);
  await supabase.from('creator_accounts').update({ is_primary: true }).eq('discord_id', discordId).eq('tiktok_handle', handle);
  await supabase.from('creators').update({ tiktok_handle: handle }).eq('discord_id', discordId);
}

// ---------- Validation ----------
function parseHandle(input) {
  let s = String(input || '').trim();
  const fromUrl = s.match(/tiktok\.com\/@([\w.]+)/i);
  if (fromUrl) s = fromUrl[1];
  s = s.replace(/^@+/, '');
  if (!/^[a-zA-Z0-9._]{2,24}$/.test(s)) return { ok: false };
  return { ok: true, value: s.toLowerCase() };
}
// One or more handles separated by commas, spaces or new lines. First one = main account.
function parseHandles(input) {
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
function parseGmv(input) {
  const s = String(input || '').toLowerCase().replace(/[$,\s]/g, '').replace(/usd$/, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!m) return { ok: false };
  const mult = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1;
  return { ok: true, value: Math.round(parseFloat(m[1]) * mult) };
}
function parseName(input) {
  const s = String(input || '').trim().replace(/\s+/g, ' ');
  const first = s.split(' ')[0] || '';
  if (first.length < 1 || first.length > 40 || /[0-9@#<>]/.test(first)) return { ok: false };
  return { ok: true, value: first };
}
function parsePhone(input) {
  const s = String(input || '').trim();
  if (!s || /^(skip|no|none|nope|n\/a|na|pass)$/i.test(s)) return { ok: true, value: null };
  if (/[a-z]/i.test(s)) return { ok: false };
  let digits = s.replace(/\D/g, '');
  if (digits.length === 10) digits = `1${digits}`;
  if (digits.length < 11 || digits.length > 15) return { ok: false };
  return { ok: true, value: `+${digits}` };
}

const QUESTIONS = [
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

// ---------- Helpers ----------
const isVerifyChannel = (channel) => String(channel?.topic || '').startsWith('verify:');
const channelUrl = (guildId, channelId) => `https://discord.com/channels/${guildId}/${channelId}`;
const money = (n) => `$${Number(n).toLocaleString('en-US')}`;

async function log(guild, payload) {
  if (!config.logChannelId) return;
  const channel = guild.channels.cache.get(config.logChannelId);
  if (channel) await channel.send(payload).catch((e) => console.error('[log]', e.message));
}

// ---------- Messages ----------
function buildStartHereMessage() {
  const embed = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setTitle('Welcome to Skinfluence 🎀')
    .setDescription([
      "Hi, I'm **Miss Glow**, the Skinfluence assistant. I'll get you set up.",
      '',
      "Before you get access to the full server, we just need to confirm you're a TikTok Shop creator.",
      '',
      'Tap **Verify me** and answer three quick questions:',
      '🎀 Your first name + TikTok Shop handle (got a few accounts? add them all)',
      '📱 Your phone number, if you want us to reach out about brand deals (optional)',
      '',
      'Takes about a minute.',
    ].join('\n'))
    .setFooter({ text: 'Skinfluence • Big goals look good on you.' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('verify:start').setLabel('Verify me').setEmoji('💖').setStyle(ButtonStyle.Success),
  );
  return { embeds: [embed], components: [row] };
}

async function sendWelcomeDM(member) {
  if (member.user.bot) return;
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(`Welcome to Skinfluence, ${member.user.globalName || member.user.username} 💖`)
    .setDescription([
      "Glad you're here. I'm **Miss Glow**, the Skinfluence assistant.",
      '',
      'For now you can only see **#start-here**. Once you verify, you get brand deals, PR packages, creator challenges and a community of TikTok Shop creators.',
      '',
      "Here's how you get in:",
      '**1.** Pop into #start-here',
      '**2.** Tap **Verify me**',
      '**3.** Answer three quick questions in the pop-up',
      '',
      "That's it. The whole server opens up, brand deals included ✨",
    ].join('\n'));
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('Take me to #start-here').setEmoji('💅').setStyle(ButtonStyle.Link)
      .setURL(channelUrl(member.guild.id, config.startHereChannelId)),
  );
  await member.send({ embeds: [embed], components: [row] }).catch(() => {});
}

// ---------- Verification (pop-up form, no channel) ----------
// creators.verified_at is the single source of truth for "verified". The Verified role follows it.
const pendingVerify = new Map(); // userId -> last answers typed, so a fix-up keeps what she already wrote
async function getCreatorRow(discordId) {
  if (!supabase) return null;
  const { data } = await supabase.from('creators').select('discord_id, verified_at').eq('discord_id', discordId).maybeSingle();
  return data || null;
}
const isVerifiedCreator = async (discordId) => Boolean((await getCreatorRow(discordId))?.verified_at);

function verifyModal(prefill = {}) {
  const input = (id, label, placeholder, max, required = true) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder)
      .setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(max);
    if (prefill[id]) t.setValue(String(prefill[id]).slice(0, max));
    return new ActionRowBuilder().addComponents(t);
  };
  return new ModalBuilder()
    .setCustomId('verify:modal')
    .setTitle("Let's get you verified")
    .addComponents(
      input('name', 'Your first name', 'Jess', 40),
      input('handles', 'TikTok handle(s), main first, comma between', '@glowwithjess, @jessbackup', 400),
      input('phone', 'Phone number (optional)', '(305) 555-0123', 25, false),
    );
}
const verifyButtonRow = (label = 'Verify me') => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('verify:start').setLabel(label).setEmoji('💖').setStyle(ButtonStyle.Success),
);

// Verify button (and the old in-channel buttons): open the form, or confirm she's already in
async function startVerification(interaction) {
  const { member } = interaction;
  if (await isVerifiedCreator(member.id)) {
    if (!member.roles.cache.has(config.verifiedRoleId)) {
      await member.roles.add(config.verifiedRoleId, 'Has a creator profile').catch(() => {});
    }
    return interaction.reply({ content: "You're already verified. Everything's open to you 💖", flags: EPHEMERAL });
  }
  if (supabase) {
    supabase.from('discord_members').update({ verify_started_at: new Date().toISOString() })
      .eq('discord_id', member.id).is('verify_started_at', null).then(() => {}, (e) => console.error('[verify] start mark failed', e.message));
  }
  return interaction.showModal(verifyModal(pendingVerify.get(member.id)));
}

// Old verification channels still have a Close button
async function closeTicket(interaction) {
  await interaction.reply({ content: 'Closing this channel in 5 seconds 👋' });
  setTimeout(() => interaction.channel.delete('Ticket closed').catch(() => {}), 5000);
}

async function handleModal(interaction) {
  if (interaction.customId !== 'verify:modal') return;
  const raw = Object.fromEntries(QUESTIONS.map((q) => [q.key, interaction.fields.getTextInputValue(q.key)]));
  const answers = {};
  const errors = [];
  for (const q of QUESTIONS) {
    const r = q.parse(raw[q.key]);
    if (r.ok) answers[q.key] = r.value;
    else errors.push(`• ${q.error}`);
  }
  if (!errors.length) {
    const taken = await takenHandles(answers.handles, interaction.user.id);
    if (taken.length) errors.push(`• ${taken.map((h) => `@${h}`).join(', ')} is already connected to another member. If it's yours, open a ticket and our team will sort it out.`);
  }
  if (errors.length) {
    pendingVerify.set(interaction.user.id, raw);
    setTimeout(() => pendingVerify.delete(interaction.user.id), 30 * 60 * 1000);
    return interaction.reply({
      content: `Almost there. Fix this and you're in:\n${errors.join('\n')}`,
      components: [verifyButtonRow('Try again')],
      flags: EPHEMERAL,
    });
  }
  pendingVerify.delete(interaction.user.id);
  await interaction.deferReply({ flags: EPHEMERAL });
  const payload = await completeOnboarding(interaction.guild, interaction.member, answers);
  await interaction.editReply(payload);
}

async function completeOnboarding(guild, member, answers) {
  try {
    await saveCreator(member, answers);
  } catch (err) {
    logError('verify-save', err, { user: member.id });
    await log(guild, { content: `⚠️ Couldn't save <@${member.id}>'s verification: ${err.message}. She was asked to try again.` });
    pendingVerify.set(member.id, { name: answers.name, handles: answers.handles.join(', '), phone: answers.phone || '' });
    return { content: "Something went wrong saving that on my end. Tap below to try again, your answers are saved 💕", components: [verifyButtonRow('Try again')] };
  }
  await member.roles.add(config.verifiedRoleId, 'Completed Miss Glow verification');
  markReferralVerified(member).catch((e) => console.error('[invites] verify credit failed', e.message));

  const glowStart = glowNextStart(await glowEvent(guild).catch(() => null));
  const callRow = glowCard(glowStart).components[0];
  const successEmbed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle("You're verified. Welcome to Skinfluence 💖")
    .setDescription([
      `**${answers.handles.map((h) => `@${h}`).join(', ')}** ${answers.handles.length > 1 ? 'are' : 'is'} verified and the whole server is open to you.`,
      answers.handles.length > 1 ? '' : null,
      answers.handles.length > 1 ? 'Need to add or swap an account later? Use `/accounts`.' : null,
      '',
      'Brand deals, PR packages and creator challenges are all open to you now.',
      '',
      glowLine(glowStart),
      '',
      'Big goals look good on you ✨',
      '',
      'I sent a copy to your DMs too.',
    ].filter((x) => x !== null).join('\n'))
    .setFooter({ text: 'Skinfluence • Pretty ambitious.' });

  member.send({ embeds: [successEmbed], components: [callRow] }).catch(() => {});

  // Staff log runs in the background so the FastMoss lookup never slows down her welcome
  (async () => {
    const fields = [
      { name: 'Name', value: answers.name, inline: true },
      { name: 'Discord', value: `<@${member.id}> (${member.user.username})`, inline: true },
      { name: answers.handles.length > 1 ? 'TikTok accounts' : 'TikTok', value: answers.handles.map((h, i) => `[@${h}](https://www.tiktok.com/@${h})${i === 0 && answers.handles.length > 1 ? ' ⭐' : ''}`).join('\n'), inline: true },
      { name: 'Phone', value: answers.phone || 'Not given', inline: true },
    ];
    if (env.FASTMOSS_API_KEY) {
      const per = [];
      for (const h of answers.handles.slice(0, 5)) {
        per.push(await lookupAccount(member.id, h, () => { rollDay(); usage.global += 1; }, { suggest: true }));
      }
      fields.push({ name: '💸 FastMoss GMV (28d)', value: await fmSummaryField(per, member.user.username), inline: true });
    }
    await log(guild, {
      embeds: [
        new EmbedBuilder()
          .setColor(config.colors.mocha)
          .setTitle('New verified creator 💖')
          .addFields(...fields)
          .setTimestamp(),
      ],
    });
  })().catch((e) => console.error('[verify] staff log failed', e.message));

  return { embeds: [successEmbed], components: [callRow] };
}

// ---------- FastMoss (MCP over HTTP) ----------
const FM_URL = env.FASTMOSS_MCP_URL || 'https://mcp.fastmoss.com/mcp';
const FM_HEADER = env.FASTMOSS_AUTH_HEADER || 'Authorization';
const FM_USER_DAILY = Number(env.FASTMOSS_USER_DAILY_LIMIT || 5);
const FM_GLOBAL_DAILY = Number(env.FASTMOSS_DAILY_CAP || 50);
const BEAUTY_CATEGORY_ID = 14; // Beauty & Personal Care

let fmSession = null;
let fmReqId = 0;
let fmReady = null;

function fmHeaders() {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  h[FM_HEADER] = FM_HEADER.toLowerCase() === 'authorization' ? `Bearer ${env.FASTMOSS_API_KEY}` : env.FASTMOSS_API_KEY;
  if (fmSession) h['Mcp-Session-Id'] = fmSession;
  return h;
}

async function fmPost(body) {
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

async function fmInit() {
  fmSession = null;
  const result = await fmPost({
    jsonrpc: '2.0', id: ++fmReqId, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'miss-glow', version: '1.0.0' } },
  });
  await fmPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return result;
}

function fmParse(result) {
  if (result?.isError) throw new Error(`FastMoss tool error: ${String(result.content?.[0]?.text || '').slice(0, 300)}`);
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find((c) => c.type === 'text')?.text;
  try { return JSON.parse(text); } catch { return text; }
}

// FastMoss is flaky (522/502 bursts). Transient failures retry with backoff; the error is
// marked transient so callers can record "FastMoss was down" instead of "not found".
function fmTransient(err) {
  return err?.status >= 500 || err?.status === 429 || err?.name === 'TimeoutError' || err?.name === 'AbortError'
    || /fetch failed|ECONNRESET|ETIMEDOUT|socket|network|empty response|Bad Gateway|Unable to connect/i.test(String(err?.message || ''));
}
async function fmCall(name, args) {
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
const fmCache = new Map();
async function cached(key, ttlHours, fn) {
  const hit = fmCache.get(key);
  if (hit && Date.now() - hit.at < ttlHours * 3600 * 1000) return { data: hit.data, fromCache: true };
  const data = await fn();
  fmCache.set(key, { at: Date.now(), data });
  return { data, fromCache: false };
}

const usage = { day: '', global: 0, users: new Map() };
const todayKey = () => new Date().toISOString().slice(0, 10);
function rollDay() {
  if (usage.day !== todayKey()) { usage.day = todayKey(); usage.global = 0; usage.users.clear(); }
  saveUsageSoon();
}
let usageTimer = null;
function saveUsageSoon() {
  if (usageTimer || !supabase) return;
  usageTimer = setTimeout(() => {
    usageTimer = null;
    setSync('fm_usage', { day: usage.day, global: usage.global, users: Object.fromEntries(usage.users) });
  }, 5000);
}
async function loadUsage() {
  const v = supabase ? (await getSync('fm_usage').catch(() => null))?.value : null;
  if (v?.day === todayKey()) {
    usage.day = v.day; usage.global = Number(v.global) || 0;
    usage.users = new Map(Object.entries(v.users || {}).map(([k, n]) => [k, Number(n) || 0]));
    console.log(`[fastmoss] restored today's usage: ${usage.global} lookups`);
  }
}
function quotaBlock(userId, isStaff) {
  rollDay();
  if (usage.global >= FM_GLOBAL_DAILY) return "The server hit today's data limit. Lookups reset at midnight UTC.";
  if (!isStaff && (usage.users.get(userId) || 0) >= FM_USER_DAILY) {
    return `You've used all ${FM_USER_DAILY} of your glow checks for today. They reset at midnight UTC.`;
  }
  return null;
}
function spend(userId) {
  rollDay();
  usage.global += 1;
  usage.users.set(userId, (usage.users.get(userId) || 0) + 1);
  saveUsageSoon();
}
function checksLeft(userId, isStaff) {
  if (isStaff) return 'Team access';
  rollDay();
  return `${Math.max(0, FM_USER_DAILY - (usage.users.get(userId) || 0))} glow checks left today`;
}

// Formatting helpers
const compact = (n) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0);
const usd = (n) => `$${compact(n)}`;
const pct = (n) => `${Number(n || 0) > 0 ? '+' : ''}${Number(n || 0).toFixed(1)}%`;
const trunc = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));

function lastCompletedWeek() {
  const d = new Date(Date.now() - 7 * 86400000);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
function lastCompletedMonth() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

function isStaffMember(member) {
  return member.permissions.has(P.Administrator) || (config.staffRoleId && member.roles.cache.has(config.staffRoleId));
}
function canUseData(member) {
  return isStaffMember(member) || member.roles.cache.has(config.verifiedRoleId);
}

async function getCreatorHandle(discordId) {
  const accounts = await getAccounts(discordId);
  if (accounts.length) return accounts[0].tiktok_handle;
  if (!supabase) return null;
  const { data, error } = await supabase.from('creators').select('tiktok_handle').eq('discord_id', discordId).maybeSingle();
  if (error) throw error;
  return data?.tiktok_handle || null;
}
async function saveFastmossGmv(discordId, gmv, handle, uid = null) {
  if (!supabase) return;
  if (handle) {
    await supabase.from('creator_accounts').update({
      gmv_28d_fastmoss: gmv, fm_status: 'found', fm_checked_at: new Date().toISOString(), fm_next_check_at: null, fm_error: null,
      ...(uid ? { fm_uid: String(uid) } : {}),
    }).eq('tiktok_handle', handle);
  }
  await recomputeCreatorGmv(discordId, gmv);
}
async function recomputeCreatorGmv(discordId, fallback = null) {
  const accounts = await getAccounts(discordId);
  const found = accounts.filter((a) => a.gmv_28d_fastmoss != null);
  const value = accounts.length ? (found.length ? found.reduce((sum, a) => sum + Number(a.gmv_28d_fastmoss), 0) : null) : fallback;
  await supabase.from('creators').update({ gmv_30d_fastmoss: value }).eq('discord_id', discordId);
}

// ---------- FastMoss lookups with a recorded outcome ----------
// Every account ends up found / not_tracked / error, so staff never see a bare "Not found".
// Errors are rechecked hourly, untracked accounts monthly (new accounts get indexed over time).
const FM_RECHECK = { error: 3600 * 1000, not_tracked: 30 * 24 * 3600 * 1000 };
async function lookupAccount(discordId, handle, onSpend, { fresh = false, suggest = false } = {}) {
  const { data: acct } = supabase
    ? await supabase.from('creator_accounts').select('fm_uid, fm_suggestion').eq('tiktok_handle', handle).maybeSingle()
    : { data: null };
  if (fresh) { fmCache.delete(`creator:${handle}`); fmCache.delete(`creatorproducts:${handle}`); }
  const now = Date.now();
  try {
    let stats = await getCreatorStats(handle, onSpend, acct?.fm_uid || null);
    if (!stats && acct?.fm_uid) { // uid lookup came back empty: fall back to the handle
      fmCache.delete(`creator:${handle}`);
      stats = await getCreatorStats(handle, onSpend);
    }
    if (stats) {
      await saveFastmossGmv(discordId, stats.gmv28, handle, stats.row?.creator?.uid);
      return { handle, status: 'found', stats };
    }
    let suggestion = acct?.fm_suggestion || null;
    if (suggest && !suggestion) {
      suggestion = await suggestFastmoss(handle, onSpend).catch(() => null);
    }
    if (supabase) {
      await supabase.from('creator_accounts').update({
        fm_status: 'not_tracked', gmv_28d_fastmoss: null, fm_checked_at: new Date(now).toISOString(),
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
        fm_status: 'error', fm_checked_at: new Date(now).toISOString(), fm_error: String(err.message || '').slice(0, 300),
        fm_next_check_at: new Date(now + FM_RECHECK.error).toISOString(),
      }).eq('tiktok_handle', handle).then(() => {}, () => {});
    }
    return { handle, status: 'error', error: err.message };
  }
}

// Staff-only hint when FastMoss has no exact match: a keyword search on the handle minus
// suffixes like "shops"/"ugc"/digits (e.g. @laneyruthshops -> @laneyruthh). Never auto-linked.
async function suggestFastmoss(handle, onSpend) {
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
async function growiGmvFor(handles, discordUsername) {
  if (!supabase) return null;
  const ors = handles.map((h) => `tiktok_handle.eq."${h}"`);
  if (discordUsername) ors.push(`discord_handle.eq."${String(discordUsername).toLowerCase()}"`);
  const { data } = await supabase.from('growi_creators').select('tiktok_handle, gmv_30d').or(ors.join(','));
  const rows = (data || []).filter((r) => r.gmv_30d != null);
  if (!rows.length) return null;
  return rows.reduce((best, r) => (Number(r.gmv_30d) > Number(best.gmv_30d) ? r : best));
}

// One line per account for staff embeds
function fmAccountLabel(r) {
  if (r.status === 'found') return usd(r.stats.gmv28);
  if (r.status === 'error') return 'FastMoss was down, rechecking';
  if (r.status === 'not_tracked') return `not tracked by FastMoss${r.suggestion ? ` (maybe ${r.suggestion.split(',').map((u) => `@${u}`).join(', ')}?)` : ''}`;
  return 'not checked yet';
}
// The FastMoss GMV field for staff embeds, with the Growi fallback
async function fmSummaryField(results, discordUsername) {
  const found = results.filter((r) => r.status === 'found');
  const total = found.reduce((s, r) => s + (r.stats.gmv28 || 0), 0);
  const glitch = found.reduce((s, r) => s + (r.stats.glitchGmv || 0), 0);
  const lines = [];
  if (found.length) lines.push(`**${usd(total)}**${results.length > 1 ? ' (all accounts)' : ''}`);
  else if (results.some((r) => r.status === 'error')) lines.push('FastMoss was down. Rechecking automatically.');
  else lines.push('Not tracked by FastMoss');
  if (results.length > 1) {
    for (const r of results) lines.push(`@${r.handle}: ${fmAccountLabel(r)}`);
  } else if (results[0]?.suggestion) {
    lines.push(`Maybe ${results[0].suggestion.split(',').map((u) => `@${u}`).join(', ')}? (check before linking)`);
  }
  if (glitch > 0) lines.push(`${usd(glitch)} placeholder-price GMV removed`);
  if (!found.length) {
    const g = await growiGmvFor(results.map((r) => r.handle), discordUsername).catch(() => null);
    if (g) lines.push(`Growi 30d GMV: **${usd(g.gmv_30d)}** (@${g.tiktok_handle})`);
  }
  return [...new Set(lines)].join('\n').slice(0, 1024);
}

// FastMoss counts every sale at the listed price, so a placeholder price (e.g. a $3,000
// pre-launch listing) inflates GMV. Beauty products at $1,000+ are treated as placeholders.
function isPlaceholderPrice(price, categoryId, rating) {
  const p = Number(price) || 0;
  return p >= 1000 && (categoryId === 14 || !rating);
}

// Creator stats with placeholder-price GMV removed. Shared by /gmv-stats and deal applications.
async function getCreatorStats(handle, onSpend, uid = null) {
  const search = await cached(`creator:${handle}`, 6, () =>
    fmCall('creator_search', { filter: uid ? { uid } : { unique_id: handle, region: 'US' }, pagesize: 1 }),
  );
  if (!search.fromCache) onSpend();
  const row = search.data?.list?.[0];
  if (!row) return null;

  let glitchGmv = 0;
  if ((row.commerce_summary?.day28_gmv || 0) > 0 && row.creator?.uid) {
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
      console.error('[fastmoss] product check failed', err.message);
    }
  }
  const cs = row.commerce_summary || {};
  return {
    row,
    glitchGmv,
    gmv28: Math.max(0, (cs.day28_gmv || 0) - glitchGmv),
    lifetimeGmv: Math.max(0, (cs.total_gmv || 0) - glitchGmv),
  };
}

function hypeLine(gmv) {
  if (gmv >= 100000) return 'Top-tier numbers. Brands notice accounts like this 👑';
  if (gmv >= 10000) return 'Strong month. Keep the momentum going 💸';
  if (gmv >= 1000) return "Solid progress. Keep posting consistently ✨";
  return 'Every account starts here. Consistent posting is what moves this number 💖';
}

// /gmv-stats
async function cmdGmvStats(interaction) {
  const staff = isStaffMember(interaction.member);
  const share = interaction.options.getBoolean('share') || false;
  const requested = interaction.options.getString('handle');
  const accountPick = interaction.options.getString('account');

  if (requested && !staff) {
    return interaction.reply({ content: 'Checking other creators is team-only. Run `/gmv-stats` with no handle to see yours.', flags: EPHEMERAL });
  }
  let handle;
  let ownAccount = false;
  if (!requested && accountPick) {
    const mine = await getAccounts(interaction.user.id);
    const parsed = parseHandle(accountPick);
    const match = parsed.ok && mine.find((a) => a.tiktok_handle === parsed.value);
    if (!match) return interaction.reply({ content: "That account isn't connected to your profile. Check `/accounts list`.", flags: EPHEMERAL });
    handle = match.tiktok_handle;
    ownAccount = true;
  } else if (requested) {
    const parsed = parseHandle(requested);
    if (!parsed.ok) return interaction.reply({ content: "That doesn't look like a TikTok handle. Try `@yourname`.", flags: EPHEMERAL });
    handle = parsed.value;
  } else {
    handle = await getCreatorHandle(interaction.user.id);
    ownAccount = true;
    if (!handle) {
      return interaction.reply({ content: "I don't have your TikTok handle yet. Verify in #start-here first and I'll pull your stats.", flags: EPHEMERAL });
    }
  }

  await interaction.deferReply(share ? {} : { flags: EPHEMERAL });
  if (!fmCache.has(`creator:${handle}`) || !fmCache.has(`creatorproducts:${handle}`)) {
    const blocked = quotaBlock(interaction.user.id, staff);
    if (blocked) return interaction.editReply({ content: blocked });
  }
  const stats = await getCreatorStats(handle, () => spend(interaction.user.id));
  const row = stats?.row;
  if (!row) {
    return interaction.editReply({ content: `I couldn't find **@${handle}** in the TikTok Shop data yet. Newer or smaller accounts can take a little while to show up, so check back in a few days.` });
  }
  const c = row.creator || {};
  const cs = row.commerce_summary || {};
  const female = row.audience_summary?.gender_distribution?.find((g) => g.gender === 'female')?.percentage;
  const topAge = [...(row.audience_summary?.age_distribution || [])].sort((a, b) => b.percentage - a.percentage)[0];

  if (ownAccount) saveFastmossGmv(interaction.user.id, stats.gmv28, handle, row.creator?.uid).catch(() => {});

  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(`@${c.unique_id || handle}'s glow report 💅`)
    .setURL(`https://www.tiktok.com/@${c.unique_id || handle}`)
    .setDescription(hypeLine(stats.gmv28))
    .addFields(
      { name: '💸 GMV (last 28 days)', value: usd(stats.gmv28), inline: true },
      { name: '🛍️ Units sold (28d)', value: compact(cs.day28_units_sold), inline: true },
      { name: '🎬 Videos posted (28d)', value: compact(cs.day28_video_count), inline: true },
      { name: '👀 Avg views per video', value: compact(cs.video_avg_play_count), inline: true },
      { name: '💕 Engagement rate', value: `${Number(cs.engagement_rate_percent || 0).toFixed(2)}%`, inline: true },
      { name: '👯 Followers', value: `${compact(c.follower_count)} (${cs.day28_follower_count >= 0 ? '+' : ''}${compact(cs.day28_follower_count)} in 28d)`, inline: true },
      { name: '👑 Lifetime GMV', value: usd(stats.lifetimeGmv), inline: true },
      { name: '📺 LIVE GMV (28d)', value: usd(cs.day28_live_gmv), inline: true },
      {
        name: '🎯 Your audience',
        value: female != null ? `${Math.round(female)}% women${topAge ? `, mostly ${topAge.age_range}` : ''}` : 'Not enough data yet',
        inline: true,
      },
    )
    .setFooter({ text: `Data via FastMoss, updated daily • ${checksLeft(interaction.user.id, staff)}` });
  if (stats.glitchGmv > 0) {
    embed.addFields({ name: '🔍 Heads up', value: `I removed ${usd(stats.glitchGmv)} from your GMV. A product you sold is listed at a placeholder price (like $3,000), so the raw data overcounts it.` });
  }
  if (c.avatar) embed.setThumbnail(c.avatar);
  return interaction.editReply({ embeds: [embed] });
}

// /topvideos  (brand -> shop -> videos selling that shop's products)
const firstPrice = (price) => {
  const m = String(price || '').match(/[\d,.]+/);
  return m ? parseFloat(m[0].replace(/,/g, '')) : 0;
};

async function cmdTopVideos(interaction) {
  const staff = isStaffMember(interaction.member);
  const share = interaction.options.getBoolean('share') || false;
  const brand = interaction.options.getString('brand').trim();
  const days = interaction.options.getInteger('days') === 7 ? 7 : 28;

  await interaction.deferReply(share ? {} : { flags: EPHEMERAL });
  const shopKey = `shop:${brand.toLowerCase()}`;
  const needsCall = !fmCache.has(shopKey) || !fmCache.has(`shopvideos:${brand.toLowerCase()}:${days}`);
  if (needsCall) {
    const blocked = quotaBlock(interaction.user.id, staff);
    if (blocked) return interaction.editReply({ content: blocked });
  }

  // 1. Find the brand's US shop (cached for a week)
  const shopRes = await cached(shopKey, 168, () =>
    fmCall('shop_search', { keywords: brand, filter: { region: 'US' }, orderby: [{ field: 'day7_gmv', order: 'desc' }], pagesize: 1 }),
  );
  if (!shopRes.fromCache) spend(interaction.user.id);
  const shop = shopRes.data?.shops?.[0];
  if (!shop?.seller_id) {
    return interaction.editReply({ content: `I couldn't find a TikTok Shop for **${brand}**. Try the exact shop name (like "medicube" or "Dr.Melaxin").` });
  }
  const shopName = shop.brand_name || shop.shop_name || brand;

  // 2. Videos selling that shop's products, ranked by units sold in the window
  const vidRes = await cached(`shopvideos:${brand.toLowerCase()}:${days}`, 6, () =>
    fmCall('shop_video_analysis', {
      filter: { seller_id: shop.seller_id, time_range_days: days },
      orderby: [{ field: 'units_sold', order: 'desc' }],
      pagesize: 5,
    }),
  );
  if (!vidRes.fromCache) spend(interaction.user.id);

  const items = vidRes.data?.videos?.items || [];
  if (!items.length) {
    return interaction.editReply({ content: `No selling videos for **${shopName}** in the last ${days} days.` });
  }
  const lines = items.map((v, i) => {
    const handle = v.creator_handle || 'unknown';
    const product = v.linked_products?.[0];
    const priceLooksFake = firstPrice(product?.price) >= 1000; // placeholder price inflates GMV
    const gmv = priceLooksFake ? 'GMV n/a' : `${usd(v.commerce_metrics?.video_gmv)} GMV`;
    const ad = v.traffic_flags?.is_ad ? ' · 💰 boosted w/ ads' : '';
    const url = `https://www.tiktok.com/@${handle}/video/${v.video_id}`;
    return [
      `**${i + 1}. @${handle}**`,
      `🛍️ ${compact(v.commerce_metrics?.video_units_sold)} sold · 💸 ${gmv} · 👀 ${compact(v.engagement_metrics?.play_count)} views${ad}`,
      `${product?.title ? `🛒 ${trunc(product.title, 70)}\n` : ''}[Watch the video](${url})`,
    ].join('\n');
  });
  const brandLine = shop.units_sold_last_7d ? `**${shopName}** sold ${compact(shop.units_sold_last_7d)} units last week 👀\n\n` : '';
  const embed = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setTitle(`Top ${shopName} videos, last ${days} days 🎀`)
    .setDescription(`${brandLine}${lines.join('\n\n')}\n\nStudy the hooks, then put your own spin on them.`)
    .setFooter({ text: `US TikTok Shop • ranked by units sold in the last ${days} days • ${checksLeft(interaction.user.id, staff)}` });
  return interaction.editReply({ embeds: [embed] });
}

// /topbrands
async function cmdTopBrands(interaction) {
  const staff = isStaffMember(interaction.member);
  const share = interaction.options.getBoolean('share') || false;
  const period = interaction.options.getString('period') || 'week';
  const category = interaction.options.getString('category') || 'beauty';
  const dateValue = period === 'month' ? lastCompletedMonth() : lastCompletedWeek();

  await interaction.deferReply(share ? {} : { flags: EPHEMERAL });
  const cacheKey = `brands:${period}:${dateValue}:${category}`;
  if (!fmCache.has(cacheKey)) {
    const blocked = quotaBlock(interaction.user.id, staff);
    if (blocked) return interaction.editReply({ content: blocked });
  }
  const filter = { date_type: period, date_value: dateValue, region: 'US' };
  if (category === 'beauty') filter.category_id = BEAUTY_CATEGORY_ID;
  const { data, fromCache } = await cached(cacheKey, 12, () =>
    fmCall('shop_rank_top_selling', { filter, orderby: [{ field: 'units_sold', order: 'desc' }], pagesize: 10 }),
  );
  if (!fromCache) spend(interaction.user.id);

  const list = data?.list || [];
  if (!list.length) {
    return interaction.editReply({ content: "The rankings for that period aren't ready yet. Try again in a bit." });
  }
  const lines = list.map((r, i) => {
    const m = r.ranking_metrics || {};
    const name = r.shop?.brand_name || r.shop?.shop_name || 'Unknown shop';
    // GMV jumping far faster than units = a placeholder price inflating GMV
    const gmvGlitch = (Number(m.gmv_growth_rate_percent) || 0) - (Number(m.units_sold_growth_rate_percent) || 0) > 100;
    const gmv = gmvGlitch ? 'GMV n/a (pricing glitch)' : `${usd(m.period_gmv)} GMV`;
    return `**${i + 1}. ${name}**\n🛍️ ${compact(m.period_units_sold)} sold (${pct(m.units_sold_growth_rate_percent)}) · 💸 ${gmv} · 👯 ${compact(m.linked_creator_count)} creators selling`;
  });
  const label = period === 'month' ? `month of ${dateValue}` : `week ${dateValue.split('-W')[1]}, ${dateValue.slice(0, 4)}`;
  const embed = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setTitle(`Top ${category === 'beauty' ? 'beauty' : 'TikTok Shop'} brands 👑 ${label}`)
    .setDescription(`${lines.join('\n\n')}\n\nLots of creators selling usually means an open affiliate program, so it's worth requesting a sample.`)
    .setFooter({ text: `US TikTok Shop • ranked by units sold • ${checksLeft(interaction.user.id, staff)}` });
  return interaction.editReply({ embeds: [embed] });
}

async function runDataCommand(interaction, fn) {
  if (!canUseData(interaction.member)) {
    return interaction.reply({ content: 'Verify in #start-here first to unlock the data tools.', flags: EPHEMERAL });
  }
  try {
    return await fn(interaction);
  } catch (err) {
    console.error(`[fastmoss] /${interaction.commandName} failed`, err);
    const msg = { content: "I couldn't load the data right now. Try again in a few minutes." };
    if (interaction.deferred || interaction.replied) return interaction.editReply(msg).catch(() => {});
    return interaction.reply({ ...msg, flags: EPHEMERAL }).catch(() => {});
  }
}

// ---------- /accounts ----------
// Team: connect handle(s) to a creator, create her profile if missing, give the Verified role
async function cmdAccountsLink(interaction) {
  if (!requireStaff(interaction)) return;
  const user = interaction.options.getUser('member');
  const parsed = parseHandles(interaction.options.getString('handle'));
  if (!parsed.ok) return interaction.reply({ content: "That doesn't look like a TikTok handle. Try `@theirname`.", flags: EPHEMERAL });
  if (user.bot) return interaction.reply({ content: "That's a bot, not a creator.", flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  const member = await interaction.guild.members.fetch(user.id).catch(() => null);
  if (!member) return interaction.editReply({ content: "She isn't in the server right now." });
  const handles = parsed.value;

  // Take the handles off anyone else's profile (e.g. added to the wrong person by mistake)
  const { data: owned, error: ownErr } = await supabase.from('creator_accounts').select('discord_id,tiktok_handle,is_primary').in('tiktok_handle', handles);
  if (ownErr) throw ownErr;
  const moved = (owned || []).filter((r) => r.discord_id !== user.id);
  for (const r of moved) {
    await supabase.from('creator_accounts').delete().eq('discord_id', r.discord_id).eq('tiktok_handle', r.tiktok_handle);
    if (r.is_primary) {
      const rest = await getAccounts(r.discord_id);
      if (rest.length) await setPrimary(r.discord_id, rest[0].tiktok_handle);
    }
  }

  // Profile
  const { data: existing } = await supabase.from('creators').select('discord_id,verified_at').eq('discord_id', user.id).maybeSingle();
  const created = !existing;
  if (created) {
    const { error } = await supabase.from('creators').insert({
      discord_id: user.id, discord_username: user.username, tiktok_handle: handles[0], verified_at: new Date().toISOString(),
    });
    if (error) throw error;
  } else if (!existing.verified_at) {
    await supabase.from('creators').update({ verified_at: new Date().toISOString() }).eq('discord_id', user.id);
  }

  // Accounts. A new profile gets the first handle as main.
  const current = await getAccounts(user.id);
  const fresh = handles.filter((h) => !current.some((a) => a.tiktok_handle === h));
  if (fresh.length) {
    const { error } = await supabase.from('creator_accounts').insert(fresh.map((h) => ({ discord_id: user.id, tiktok_handle: h, is_primary: false })));
    if (error) throw error;
  }
  if (created || !current.length) await setPrimary(user.id, handles[0]);
  if (env.FASTMOSS_API_KEY) {
    (async () => { for (const h of handles.slice(0, 5)) await lookupAccount(user.id, h, () => { rollDay(); usage.global += 1; }, { suggest: true }); })()
      .catch((e) => console.error('[accounts] fastmoss lookup failed', e.message));
  }

  // Role
  let roleNote = '';
  if (!member.roles.cache.has(config.verifiedRoleId)) {
    try {
      await member.roles.add(config.verifiedRoleId, `Verified by ${interaction.user.username} via /accounts link`);
      markReferralVerified(member).catch((e) => console.error('[invites] verify credit failed', e.message));
      roleNote = 'Gave her the Verified role.';
    } catch (e) {
      roleNote = `⚠️ Couldn't add the Verified role: ${e.message}`;
    }
  } else {
    roleNote = 'She already had the Verified role.';
  }

  const accounts = await getAccounts(user.id);
  const movedNote = moved.length ? `\nMoved ${moved.map((r) => `@${r.tiktok_handle} off <@${r.discord_id}>`).join(', ')}.` : '';
  await log(interaction.guild, { content: `🔗 <@${interaction.user.id}> linked ${handles.map((h) => `[@${h}](https://www.tiktok.com/@${h})`).join(', ')} to <@${user.id}>${created ? ' (new profile)' : ''}.${movedNote}` });
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle('Creator linked 💖')
    .setDescription([
      `<@${user.id}> ${created ? 'now has a creator profile' : 'profile updated'}. ${roleNote}${movedNote}`,
      '',
      accounts.map((a) => `${a.is_primary ? '⭐' : '🎀'} [@${a.tiktok_handle}](https://www.tiktok.com/@${a.tiktok_handle})${a.is_primary ? ' (main)' : ''}`).join('\n'),
      '',
      'She can apply for brand deals right away.',
    ].join('\n'));
  return interaction.editReply({ embeds: [embed] });
}

async function cmdAccounts(interaction) {
  if (!supabase) return interaction.reply({ content: OOPS, flags: EPHEMERAL });
  if (interaction.options.getSubcommand() === 'link') return cmdAccountsLink(interaction);
  const { data: creator } = await supabase.from('creators').select('discord_id').eq('discord_id', interaction.user.id).maybeSingle();
  if (!creator) {
    if (isStaffMember(interaction.member)) {
      return interaction.reply({ content: "To connect a creator's TikTok, use `/accounts link` and pick her. `/accounts add` only adds to your own profile.", flags: EPHEMERAL });
    }
    return interaction.reply({ content: 'I need your TikTok handle to finish your creator profile first 🎀', components: [verifyButtonRow('Finish my profile')], flags: EPHEMERAL });
  }
  const sub = interaction.options.getSubcommand();
  await interaction.deferReply({ flags: EPHEMERAL });
  let accounts = await getAccounts(interaction.user.id);
  const footer = 'Skinfluence • Big goals look good on you.';

  if (sub === 'add') {
    const parsed = parseHandles(interaction.options.getString('handle'));
    if (!parsed.ok) return interaction.editReply({ content: "That doesn't look like a TikTok handle. Try `@yourname`." });
    const fresh = parsed.value.filter((h) => !accounts.some((a) => a.tiktok_handle === h));
    if (!fresh.length) return interaction.editReply({ content: "That account is already connected." });
    const taken = await takenHandles(fresh, interaction.user.id);
    if (taken.length) {
      return interaction.editReply({ content: `${taken.map((h) => `@${h}`).join(', ')} is already connected to another member 🙈 If it's yours, open a ticket in #open-a-ticket and our team will sort it out.` });
    }
    const rows = fresh.map((h, i) => ({ discord_id: interaction.user.id, tiktok_handle: h, is_primary: !accounts.length && i === 0 }));
    const { error } = await supabase.from('creator_accounts').insert(rows);
    if (error) throw error;
    if (!accounts.length) await setPrimary(interaction.user.id, fresh[0]);
    await log(interaction.guild, { content: `🔗 <@${interaction.user.id}> connected ${fresh.map((h) => `[@${h}](https://www.tiktok.com/@${h})`).join(', ')}` });
    if (env.FASTMOSS_API_KEY) {
      const uid = interaction.user.id;
      (async () => { for (const h of fresh.slice(0, 5)) await lookupAccount(uid, h, () => { rollDay(); usage.global += 1; }); })()
        .catch((e) => console.error('[accounts] fastmoss lookup failed', e.message));
    }
    accounts = await getAccounts(interaction.user.id);
  }

  if (sub === 'remove') {
    const parsed = parseHandle(interaction.options.getString('handle'));
    const target = parsed.ok && accounts.find((a) => a.tiktok_handle === parsed.value);
    if (!target) return interaction.editReply({ content: "That account isn't connected to your profile." });
    if (accounts.length === 1) {
      return interaction.editReply({ content: "That's your only connected account. Add your new one first with `/accounts add`, then remove this one." });
    }
    await supabase.from('creator_accounts').delete().eq('discord_id', interaction.user.id).eq('tiktok_handle', target.tiktok_handle);
    accounts = await getAccounts(interaction.user.id);
    if (target.is_primary) await setPrimary(interaction.user.id, accounts[0].tiktok_handle);
    await log(interaction.guild, { content: `✂️ <@${interaction.user.id}> removed @${target.tiktok_handle}${target.is_primary ? ` (was main, now @${accounts[0].tiktok_handle})` : ''}` });
    accounts = await getAccounts(interaction.user.id);
  }

  if (sub === 'main') {
    const parsed = parseHandle(interaction.options.getString('handle'));
    const target = parsed.ok && accounts.find((a) => a.tiktok_handle === parsed.value);
    if (!target) return interaction.editReply({ content: "That account isn't connected to your profile. Add it first with `/accounts add`." });
    await setPrimary(interaction.user.id, target.tiktok_handle);
    accounts = await getAccounts(interaction.user.id);
  }

  const titles = {
    list: 'Your connected accounts 💅',
    add: 'Account added 💖',
    remove: 'Account removed ✂️',
    main: 'Main account updated 👑',
  };
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(titles[sub] || titles.list)
    .setDescription([
      accounts.map((a) => `${a.is_primary ? '⭐' : '🎀'} [@${a.tiktok_handle}](https://www.tiktok.com/@${a.tiktok_handle})${a.is_primary ? ' (main)' : ''}${a.gmv_28d_fastmoss != null ? ` · ${usd(a.gmv_28d_fastmoss)} last check` : ''}`).join('\n') || 'No accounts yet',
      '',
      '`/accounts add` to connect another · `/accounts remove` if one gets banned · `/accounts main` to switch your main',
      'Your main account is the one `/gmv-stats` shows by default.',
      ...(sub === 'add' && isStaffMember(interaction.member) ? ['', "Team tip: this added to **your own** profile. To connect a creator's account, use `/accounts link` and pick her."] : []),
    ].join('\n'))
    .setFooter({ text: footer });
  return interaction.editReply({ embeds: [embed] });
}

// Autocomplete: suggest the member's own connected accounts
async function handleAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  const wantsOwnAccounts =
    (interaction.commandName === 'accounts' && ['remove', 'main'].includes(interaction.options.getSubcommand(false))) ||
    (interaction.commandName === 'gmv-stats' && focused.name === 'account');
  if (!wantsOwnAccounts) return interaction.respond([]);
  const accounts = await getAccounts(interaction.user.id).catch(() => []);
  const q = String(focused.value || '').toLowerCase().replace(/^@/, '');
  return interaction.respond(
    accounts
      .filter((a) => a.tiktok_handle.includes(q))
      .slice(0, 25)
      .map((a) => ({ name: `@${a.tiktok_handle}${a.is_primary ? ' ⭐ main' : ''}`, value: a.tiktok_handle })),
  );
}

// ---------- Team tools: custom embeds + brand deals ----------
const EMBED_COLORS = { mocha: 0x8b5e56, mauve: 0xd4a5b4, blush: 0xf8e7ea, nude: 0xe7c9bd, charcoal: 0x2e2a28 };
const pendingForms = new Map();

function stash(data) {
  const key = Math.random().toString(36).slice(2, 10);
  pendingForms.set(key, data);
  setTimeout(() => pendingForms.delete(key), 30 * 60 * 1000);
  return key;
}
function textRow(id, label, { placeholder, style = TextInputStyle.Short, required = false, max = 256, value } = {}) {
  const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
  if (placeholder) input.setPlaceholder(placeholder);
  if (value) input.setValue(String(value).slice(0, max));
  return new ActionRowBuilder().addComponents(input);
}
function field(interaction, id) {
  try { return interaction.fields.getTextInputValue(id).trim(); } catch { return ''; }
}
function parseButton(raw) {
  if (!raw) return null;
  const [label, url] = raw.split('|').map((x) => x.trim());
  if (!label || !/^https?:\/\/\S+$/i.test(url || '')) return null;
  return { label: label.slice(0, 80), url };
}
function pingPayload(ping) {
  if (ping === 'everyone') return { content: '@everyone', allowedMentions: { parse: ['everyone'] } };
  if (ping === 'here') return { content: '@here', allowedMentions: { parse: ['everyone'] } };
  return { allowedMentions: { parse: [] } };
}
function imageFile(att) {
  if (!att) return null;
  const ext = (att.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  return { url: att.url, name: `skinfluence-${Date.now()}.${ext}` };
}
function parseMessageLink(link) {
  const m = String(link || '').match(/channels\/(\d+)\/(\d+)\/(\d+)/);
  return m ? { channelId: m[2], messageId: m[3] } : null;
}
function requireStaff(interaction) {
  if (isStaffMember(interaction.member)) return true;
  interaction.reply({ content: 'This one is for the Skinfluence team only.', flags: EPHEMERAL }).catch(() => {});
  return false;
}
function postError(err, channelId) {
  if (err?.code === 50013 || err?.code === 50001) {
    return `I don't have permission to post in <#${channelId}> 🙈 Add Miss Glow to that channel's permissions (View, Send Messages, Embed Links, Attach Files) and try again.`;
  }
  return `Something went wrong posting that: ${err?.message || 'unknown error'}`;
}

// /embed
async function cmdEmbed(interaction) {
  if (!requireStaff(interaction)) return;
  const channel = interaction.options.getChannel('channel');
  const att = interaction.options.getAttachment('image');
  if (att && !att.contentType?.startsWith('image/')) {
    return interaction.reply({ content: 'That needs to be an image file (PNG, JPG or GIF).', flags: EPHEMERAL });
  }
  const p = {
    channelId: channel.id,
    color: interaction.options.getString('color') || 'mauve',
    ping: interaction.options.getString('ping') || 'none',
    image: imageFile(att),
  };
  const quickTitle = (interaction.options.getString('title') || '').trim();
  const quickText = (interaction.options.getString('text') || '').replace(/\\n/g, '\n').trim();
  if (quickText) {
    // Typed straight into the command: post right away, no form
    await interaction.deferReply({ flags: EPHEMERAL });
    return postCustomEmbed(interaction, p, {
      title: quickTitle,
      body: quickText,
      footer: (interaction.options.getString('footer') || '').trim(),
      rawButton: (interaction.options.getString('button') || '').trim(),
    });
  }
  const key = stash(p);
  const modal = new ModalBuilder()
    .setCustomId(`embed:create:${key}`)
    .setTitle('Create an embed 🎀')
    .addComponents(
      textRow('title', 'Title (optional)', { placeholder: 'The Girl Code 📜', value: quickTitle }),
      textRow('body', 'Text (supports **bold**, lists, # headings)', { style: TextInputStyle.Paragraph, required: true, max: 4000, placeholder: 'Write your rules, announcement, anything...' }),
      textRow('footer', 'Footer (optional)', { placeholder: 'Skinfluence • Big goals look good on you.', max: 2048 }),
      textRow('button', 'Link button (optional): Label | URL', { placeholder: 'Book a call | https://calendly.com/...', max: 500 }),
    );
  return interaction.showModal(modal);
}

async function submitEmbedCreate(interaction, key) {
  const p = pendingForms.get(key);
  if (!p) return interaction.reply({ content: 'That form expired. Run `/embed` again 💕', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  return postCustomEmbed(interaction, p, {
    title: field(interaction, 'title'),
    body: field(interaction, 'body'),
    footer: field(interaction, 'footer'),
    rawButton: field(interaction, 'button'),
  }, key);
}

async function postCustomEmbed(interaction, p, { title, body, footer, rawButton }, key) {
  const button = parseButton(rawButton);
  const embed = new EmbedBuilder().setColor(EMBED_COLORS[p.color] ?? config.colors.mauve).setDescription(body);
  if (title) embed.setTitle(title);
  if (footer) embed.setFooter({ text: footer });
  if (p.image) embed.setImage(`attachment://${p.image.name}`);

  const payload = {
    ...pingPayload(p.ping),
    embeds: [embed],
    components: button
      ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel(button.label).setStyle(ButtonStyle.Link).setURL(button.url))]
      : [],
    files: p.image ? [{ attachment: p.image.url, name: p.image.name }] : [],
  };
  try {
    const channel = await interaction.guild.channels.fetch(p.channelId);
    const msg = await channel.send(payload);
    if (key) pendingForms.delete(key);
    const warn = rawButton && !button ? '\n⚠️ I skipped the button. Format it like `Label | https://link.com`' : '';
    return interaction.editReply({ content: `Posted in <#${p.channelId}> ✨ [Jump to it](${msg.url})\nTo change it later: \`/embed-edit\` with the message link.${warn}` });
  } catch (err) {
    console.error('[embed] post failed', err);
    return interaction.editReply({ content: postError(err, p.channelId) });
  }
}

// /embed-edit
async function cmdEmbedEdit(interaction) {
  if (!requireStaff(interaction)) return;
  const ids = parseMessageLink(interaction.options.getString('message_link'));
  if (!ids) return interaction.reply({ content: 'Paste the message link: right-click the message → Copy Message Link 💕', flags: EPHEMERAL });
  const channel = await interaction.guild.channels.fetch(ids.channelId).catch(() => null);
  const msg = channel ? await channel.messages.fetch(ids.messageId).catch(() => null) : null;
  if (!msg || msg.author.id !== interaction.client.user.id || !msg.embeds.length) {
    return interaction.reply({ content: 'I can only edit embeds that I posted.', flags: EPHEMERAL });
  }
  const e = msg.embeds[0];
  const linkBtn = msg.components?.[0]?.components?.find((c) => c.url);
  const hasAppButton = msg.components?.some((r) => r.components.some((c) => c.customId));
  const rows = [
    textRow('title', 'Title (optional)', { value: e.title }),
    textRow('body', 'Text', { style: TextInputStyle.Paragraph, required: true, max: 4000, value: e.description }),
    textRow('footer', 'Footer (optional)', { max: 2048, value: e.footer?.text }),
  ];
  if (!hasAppButton) rows.push(textRow('button', 'Link button (optional): Label | URL', { max: 500, value: linkBtn ? `${linkBtn.label} | ${linkBtn.url}` : '' }));
  const modal = new ModalBuilder().setCustomId(`embed:edit:${ids.channelId}:${ids.messageId}`).setTitle('Edit embed ✏️').addComponents(...rows);
  return interaction.showModal(modal);
}

async function submitEmbedEdit(interaction, channelId, messageId) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
  const msg = channel ? await channel.messages.fetch(messageId).catch(() => null) : null;
  if (!msg) return interaction.editReply({ content: "I can't find that message anymore 🙈" });
  const title = field(interaction, 'title');
  const footer = field(interaction, 'footer');
  const embed = EmbedBuilder.from(msg.embeds[0]).setDescription(field(interaction, 'body'));
  embed.setTitle(title || null);
  embed.setFooter(footer ? { text: footer } : null);

  const hasAppButton = msg.components?.some((r) => r.components.some((c) => c.customId));
  let components = msg.components;
  if (!hasAppButton) {
    const button = parseButton(field(interaction, 'button'));
    components = button
      ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel(button.label).setStyle(ButtonStyle.Link).setURL(button.url))]
      : [];
  }
  await msg.edit({ embeds: [embed], components });
  return interaction.editReply({ content: `Updated ✨ [Jump to it](${msg.url})` });
}

// /brand-deal
function buildDealEmbed(deal, imageName) {
  const embed = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setAuthor({ name: '💌 NEW BRAND DEAL' })
    .setDescription(`# ${deal.title}\n\n${deal.description}`)
    .setFooter({ text: 'One tap to apply. Big goals look good on you 💖' });
  if (deal.requirements) embed.addFields({ name: '🎀 The details', value: deal.requirements.slice(0, 1024) });
  if (deal.deadline) embed.addFields({ name: '⏰ Apply by', value: deal.deadline.slice(0, 1024), inline: true });
  if (imageName) embed.setImage(`attachment://${imageName}`);
  return embed;
}

async function cmdBrandDeal(interaction) {
  if (!requireStaff(interaction)) return;
  const att = interaction.options.getAttachment('image');
  if (att && !att.contentType?.startsWith('image/')) {
    return interaction.reply({ content: 'That needs to be an image file (PNG, JPG or GIF).', flags: EPHEMERAL });
  }
  const links = {};
  for (const [opt, col] of [['campaign_link', 'campaign_link'], ['trybe_link', 'trybe_link'], ['whatsapp_link', 'whatsapp_link']]) {
    const v = (interaction.options.getString(opt) || '').trim();
    if (!v) continue;
    if (!/^https?:\/\/\S+$/i.test(v)) {
      return interaction.reply({ content: `\`${opt}\` needs to be a full link starting with https:// 🙈`, flags: EPHEMERAL });
    }
    links[col] = v;
  }
  const key = stash({
    postChannelId: interaction.options.getChannel('post_channel').id,
    submissionsChannelId: interaction.options.getChannel('submissions_channel').id,
    ping: interaction.options.getString('ping') || 'everyone',
    image: imageFile(att),
    links,
    approvalRoleId: interaction.options.getRole('approval_role')?.id || null,
    dealRoomCategoryId: interaction.options.getChannel('deal_room_category')?.id || null,
  });
  const modal = new ModalBuilder()
    .setCustomId(`deal:create:${key}`)
    .setTitle('New brand deal 💌')
    .addComponents(
      textRow('title', 'Deal title (shows in big text)', { required: true, placeholder: 'medicube x Skinfluence: PAID collab 💸' }),
      textRow('description', 'Describe the deal', { style: TextInputStyle.Paragraph, required: true, max: 3000, placeholder: "What's the deal, what's the pay, what do creators get..." }),
      textRow('requirements', 'Requirements / perks (optional)', { style: TextInputStyle.Paragraph, max: 1000, placeholder: '• 5K+ GMV in the last 30 days\n• 2 videos in 14 days\n• Free full-size products' }),
      textRow('deadline', 'Apply by (optional)', { max: 100, placeholder: 'Friday, Oct 24' }),
      textRow('acceptance', 'Acceptance message ({user}, {deal} work)', {
        style: TextInputStyle.Paragraph, max: 2000,
        value: DEFAULT_ACCEPTANCE,
      }),
    );
  return interaction.showModal(modal);
}

async function submitBrandDeal(interaction, key) {
  const p = pendingForms.get(key);
  if (!p) return interaction.reply({ content: 'That form expired. Run `/brand-deal` again 💕', flags: EPHEMERAL });
  if (!supabase) return interaction.reply({ content: 'Brand deals need the database connected 🙈', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });

  const deal = {
    title: field(interaction, 'title'),
    description: field(interaction, 'description'),
    requirements: field(interaction, 'requirements') || null,
    deadline: field(interaction, 'deadline') || null,
    post_channel_id: p.postChannelId,
    submissions_channel_id: p.submissionsChannelId,
    created_by: interaction.user.id,
    ...p.links,
    approval_role_id: p.approvalRoleId,
    deal_room_category_id: p.dealRoomCategoryId,
    acceptance_message: field(interaction, 'acceptance') || null,
  };
  const { data: saved, error } = await supabase.from('brand_deals').insert(deal).select('id').single();
  if (error) throw error;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`deal:apply:${saved.id}`).setLabel('Apply now').setEmoji('💖').setStyle(ButtonStyle.Success),
  );
  try {
    const channel = await interaction.guild.channels.fetch(p.postChannelId);
    const msg = await channel.send({
      ...pingPayload(p.ping),
      embeds: [buildDealEmbed(deal, p.image?.name)],
      components: [row],
      files: p.image ? [{ attachment: p.image.url, name: p.image.name }] : [],
    });
    await supabase.from('brand_deals').update({ message_id: msg.id }).eq('id', saved.id);
    pendingForms.delete(key);
    const setup = [
      p.links.campaign_link ? '✅ Campaign registration link' : '➖ No campaign link',
      p.links.trybe_link ? '✅ Trybe link' : '➖ No Trybe link',
      p.links.whatsapp_link ? '✅ WhatsApp group link' : '➖ No WhatsApp link',
      p.approvalRoleId ? `✅ Approved creators and floaters get <@&${p.approvalRoleId}>` : '➖ No role on approval',
      p.dealRoomCategoryId ? `✅ Private deal room opens in <#${p.dealRoomCategoryId}>` : '➖ No deal rooms (acceptance goes by DM)',
    ].join('\n');
    return interaction.editReply({
      content: `Brand deal is live in <#${p.postChannelId}> 💌 [Jump to it](${msg.url})\nApplications will land in <#${p.submissionsChannelId}> with Approve / Floater / Pass buttons.\n\n**When you approve someone:**\n${setup}\n\nClose it anytime with \`/close-deal\` and the message link.`,
    });
  } catch (err) {
    console.error('[deal] post failed', err);
    await supabase.from('brand_deals').delete().eq('id', saved.id);
    return interaction.editReply({ content: postError(err, p.postChannelId) });
  }
}

// One-tap apply: everything we need is already on her profile
async function dealApplyButton(interaction, dealId) {
  if (!supabase) return interaction.reply({ content: OOPS, flags: EPHEMERAL });
  if (!interaction.member.roles.cache.has(config.verifiedRoleId) && !isStaffMember(interaction.member)) {
    return interaction.reply({ content: 'Verify first to apply for brand deals. It takes about a minute.', components: [verifyButtonRow()], flags: EPHEMERAL });
  }
  await interaction.deferReply({ flags: EPHEMERAL });
  const [{ data: deal }, { data: creator }] = await Promise.all([
    supabase.from('brand_deals').select('*').eq('id', dealId).maybeSingle(),
    supabase.from('creators').select('*').eq('discord_id', interaction.user.id).maybeSingle(),
  ]);
  if (!deal || deal.status !== 'open') {
    return interaction.editReply({ content: 'This deal just closed. More are on the way, so keep an eye on the channel 💌' });
  }
  if (!creator) {
    return interaction.editReply({ content: "I just need your TikTok handle to finish your creator profile 🎀 Tap below, it takes 20 seconds, then apply again.", components: [verifyButtonRow('Finish my profile')] });
  }

  const { data: application, error } = await supabase.from('deal_applications')
    .insert({ deal_id: dealId, discord_id: interaction.user.id, phone: creator.contact_value || null })
    .select('id').single();
  if (error?.code === '23505') {
    return interaction.editReply({ content: "You've already applied to this one. If you're selected, you'll hear from me in your DMs 💌" });
  }
  if (error) throw error;
  const phone = { value: creator.contact_value || 'Not on file' };

  // Confirm to her instantly; the team card (with live stats) builds after
  const confirm = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle("Application received 💌")
    .setDescription([
      `Your application for **${deal.title}** is in.`,
      '',
      '**What happens next:**',
      '🎀 Our team reviews every application by hand',
      "💌 If you're selected, you'll hear from me right here in your DMs",
      deal.deadline ? `⏰ Applications close: ${deal.deadline}` : null,
      '',
      'In the meantime, keep posting. Big goals look good on you ✨',
    ].filter((x) => x !== null).join('\n'))
    .setFooter({ text: 'Skinfluence • Pretty ambitious.' });
  const dmOk = await interaction.user.send({ embeds: [confirm] }).then(() => true).catch(() => false);
  await interaction.editReply(dmOk
    ? { content: `Applied 💌 Your application for **${deal.title}** is in. I sent the details to your DMs.` }
    : { embeds: [confirm] });

  const accounts = await getAccounts(interaction.user.id).catch(() => []);
  const handles = accounts.length ? accounts.map((a) => a.tiktok_handle) : creator?.tiktok_handle ? [creator.tiktok_handle] : [];

  // Live FastMoss stats for every connected account (best effort, max 5)
  const perAccount = [];
  if (env.FASTMOSS_API_KEY) {
    for (const h of handles.slice(0, 5)) {
      perAccount.push(await lookupAccount(interaction.user.id, h, () => { rollDay(); usage.global += 1; }, { suggest: true }));
    }
  }
  const main = perAccount.find((x) => x.stats)?.stats || null;
  const fm = main?.row || null;
  const cs = fm?.commerce_summary || {};
  const fmGmv = perAccount.length
    ? await fmSummaryField(perAccount, interaction.user.username)
    : creator?.gmv_30d_fastmoss != null ? `${usd(creator.gmv_30d_fastmoss)} (last check)` : 'Not checked yet';
  const accountLines = handles.map((h, i) => {
    const st = perAccount.find((x) => x.handle === h)?.stats;
    const stat = st ? ` · ${usd(st.gmv28)} · ${compact(st.row.creator?.follower_count)} followers` : '';
    return `[@${h}](https://www.tiktok.com/@${h})${i === 0 && handles.length > 1 ? ' ⭐' : ''}${stat}`;
  }).join('\n') || 'Not on file';
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(`New application 💌 ${trunc(deal.title, 200)}`)
    .addFields(
      { name: 'Creator', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Name', value: creator?.full_name || 'Not on file', inline: true },
      { name: handles.length > 1 ? `TikTok accounts (${handles.length})` : 'TikTok', value: accountLines.slice(0, 1024), inline: handles.length <= 1 },
      { name: 'Phone', value: phone.value, inline: true },
      { name: 'Reported 30d GMV', value: creator?.gmv_30d_reported != null ? money(creator.gmv_30d_reported) : 'Not on file', inline: true },
      { name: 'FastMoss 28d GMV', value: fmGmv, inline: true },
    )
    .setTimestamp();
  if (fm && handles.length <= 1) {
    embed.addFields(
      { name: 'Followers', value: compact(fm.creator?.follower_count), inline: true },
      { name: 'Avg views', value: compact(cs.video_avg_play_count), inline: true },
      { name: 'Engagement', value: `${Number(cs.engagement_rate_percent || 0).toFixed(2)}%`, inline: true },
    );
  }
  if (fm?.creator?.avatar) embed.setThumbnail(fm.creator.avatar);
  if (deal.message_id) embed.addFields({ name: 'Deal post', value: `[View the deal](https://discord.com/channels/${interaction.guild.id}/${deal.post_channel_id}/${deal.message_id})` });

  const subChannel = await interaction.guild.channels.fetch(deal.submissions_channel_id).catch(() => null);
  if (subChannel) {
    await subChannel.send({ embeds: [embed], components: [decisionRow(application.id)], allowedMentions: { parse: [] } }).then((m) =>
      supabase.from('deal_applications').update({ submission_channel_id: m.channel.id, submission_message_id: m.id }).eq('id', application.id),
    ).catch(async (err) => {
      console.error('[deal] submission post failed', err);
      await log(interaction.guild, { content: `⚠️ Couldn't post an application to <#${deal.submissions_channel_id}>. Give Miss Glow access to that channel.`, embeds: [embed] });
    });
  } else {
    await log(interaction.guild, { content: '⚠️ Submissions channel for this deal no longer exists.', embeds: [embed] });
  }
}

// ---------- Approve / Waitlist / Pass ----------
const DEFAULT_ACCEPTANCE = "Congrats {user}! You've been selected for **{deal}** 👑\nWe're so excited to have you on this one. Complete the steps below so we can get you set up 💖";

const FLOATER_ACCEPTANCE = "Congrats {user}! You're in on **{deal}** as a floater 🎀\nFloaters are performance-only: you earn commission on your sales, with no retainer. You still get free samples and a spot in the brand's coaching chat, and floaters who post consistently are first in line when a retainer spot opens up.\nComplete the steps below to get set up 💖";

// status: pending | waitlisted | floater | approved | passed. Floaters can still be upgraded with Approve.
function decisionRow(appId, { status = 'pending' } = {}) {
  const final = ['approved', 'passed'].includes(status);
  const floater = status === 'floater';
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`dapp:approve:${appId}`).setLabel(floater ? 'Upgrade to retainer' : 'Approve').setEmoji('👑').setStyle(ButtonStyle.Success).setDisabled(final),
    new ButtonBuilder().setCustomId(`dapp:floater:${appId}`).setLabel('Floater').setEmoji('🎀').setStyle(ButtonStyle.Primary).setDisabled(final || floater),
    new ButtonBuilder().setCustomId(`dapp:pass:${appId}`).setLabel('Pass').setEmoji('🤍').setStyle(ButtonStyle.Danger).setDisabled(final || floater),
  );
}

function acceptancePayload(deal, member, creator, { floater = false } = {}) {
  const name = creator?.full_name?.split(' ')[0] || member.displayName;
  const text = (floater ? FLOATER_ACCEPTANCE : (deal.acceptance_message || DEFAULT_ACCEPTANCE))
    .replace(/\{user\}/g, name)
    .replace(/\{deal\}/g, deal.title);
  const steps = [];
  const buttons = [];
  if (deal.campaign_link) {
    steps.push('Register for the campaign');
    buttons.push(new ButtonBuilder().setLabel('Register for the campaign').setEmoji('📝').setStyle(ButtonStyle.Link).setURL(deal.campaign_link));
  }
  if (deal.trybe_link) {
    steps.push('Join us on Trybe');
    buttons.push(new ButtonBuilder().setLabel('Join on Trybe').setEmoji('✨').setStyle(ButtonStyle.Link).setURL(deal.trybe_link));
  }
  if (deal.whatsapp_link) {
    steps.push('Hop in the WhatsApp group chat');
    buttons.push(new ButtonBuilder().setLabel('Join the group chat').setEmoji('💬').setStyle(ButtonStyle.Link).setURL(deal.whatsapp_link));
  }
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(floater ? "You're in as a floater 🎀" : 'You got the deal 👑')
    .setDescription(text)
    .setFooter({ text: 'Skinfluence • Big goals look good on you.' });
  if (steps.length) embed.addFields({ name: '💌 Your next steps', value: steps.map((s, i) => `**${i + 1}.** ${s}`).join('\n') });
  return { embeds: [embed], components: buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : [] };
}

const DECISION_STYLE = {
  approved: { color: 0x57f287, label: '👑 Approved' },
  waitlisted: { color: 0xf8e7ea, label: '⏳ Waitlisted' },
  floater: { color: 0xd8a7b1, label: '🎀 Floater (performance only)' },
  passed: { color: 0x2e2a28, label: '🤍 Passed' },
};

async function handleDecision(interaction, action, appId) {
  if (!isStaffMember(interaction.member)) {
    return interaction.reply({ content: 'Only the Skinfluence team can make decisions here.', flags: EPHEMERAL });
  }
  await interaction.deferUpdate();
  const { data: app } = await supabase.from('deal_applications').select('*').eq('id', appId).maybeSingle();
  if (!app) return interaction.followUp({ content: "I can't find that application anymore 🙈", flags: EPHEMERAL });
  if (['approved', 'passed'].includes(app.status)) {
    return interaction.followUp({ content: `This one was already ${app.status} by <@${app.decided_by}> 💅`, flags: EPHEMERAL });
  }
  const [{ data: deal }, { data: creator }] = await Promise.all([
    supabase.from('brand_deals').select('*').eq('id', app.deal_id).maybeSingle(),
    supabase.from('creators').select('*').eq('discord_id', app.discord_id).maybeSingle(),
  ]);
  if (!deal) return interaction.followUp({ content: 'That brand deal was deleted 🙈', flags: EPHEMERAL });
  if (app.status === 'floater' && action !== 'approve') {
    return interaction.followUp({ content: `She's already a floater (set by <@${app.decided_by}>). Use **Upgrade to retainer** to move her up.`, flags: EPHEMERAL });
  }

  const status = { approve: 'approved', floater: 'floater', waitlist: 'waitlisted', pass: 'passed' }[action];
  if (!status) return;
  const member = await interaction.guild.members.fetch(app.discord_id).catch(() => null);
  const notes = [];
  let dealRoomId = null;

  if (status === 'approved' || status === 'floater') {
    if (!member) notes.push("⚠️ She's no longer in the server");
    if (member && deal.approval_role_id) {
      await member.roles.add(deal.approval_role_id, `${status === 'floater' ? 'Floater' : 'Approved'} for ${deal.title}`)
        .then(() => notes.push(`🎀 Gave her <@&${deal.approval_role_id}>`))
        .catch(() => notes.push(`⚠️ Couldn't give <@&${deal.approval_role_id}> (move Miss Glow's role above it)`));
    }
    const payload = member ? acceptancePayload(deal, member, creator, { floater: status === 'floater' }) : null;
    if (member && deal.deal_room_category_id && status === 'approved') {
      try {
        const handle = (creator?.tiktok_handle || member.user.username).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30);
        const brandSlug = deal.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
        const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
        const overwrites = [
          { id: interaction.guild.roles.everyone.id, deny: [P.ViewChannel] },
          { id: member.id, allow },
          { id: interaction.client.user.id, allow: [...allow, P.ManageChannels, P.ManageMessages] },
        ];
        if (config.staffRoleId) overwrites.push({ id: config.staffRoleId, allow: [...allow, P.ManageMessages] });
        const room = await interaction.guild.channels.create({
          name: `${brandSlug}-${handle}`.slice(0, 95),
          type: ChannelType.GuildText,
          parent: deal.deal_room_category_id,
          topic: `${deal.title} • ${creator?.full_name || member.displayName}`,
          permissionOverwrites: overwrites,
        });
        dealRoomId = room.id;
        await room.send({ content: `<@${member.id}> 💖`, ...payload, allowedMentions: { users: [member.id] } });
        const brief = await room.send({ embeds: [buildDealEmbed(deal)] });
        await brief.pin().catch(() => {});
        notes.push(`🏠 Deal room: <#${room.id}>`);
      } catch (err) {
        console.error('[deal] room failed', err);
        notes.push("⚠️ Couldn't open the deal room (check Miss Glow's access to that category)");
      }
    }
    if (member) {
      const dm = await member.send(payload).then(() => true).catch(() => false);
      notes.push(dm ? (status === 'floater' ? '💌 Floater DM sent' : '💌 Acceptance DM sent') : `⚠️ Her DMs are closed${dealRoomId ? ', but the deal room has everything' : ', reach out directly'}`);
    }
  }

  if (status === 'waitlisted' && member) {
    const dm = await member.send({
      embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle("You're on the waitlist ⏳")
        .setDescription(`Thanks for applying to **${deal.title}** 💕 Spots filled up fast, but you're officially on the list. If a spot opens up, you're first in line.`)
        .setFooter({ text: 'Skinfluence • Big goals look good on you.' })],
    }).then(() => true).catch(() => false);
    notes.push(dm ? '💌 Waitlist DM sent' : '⚠️ Her DMs are closed');
  }

  if (status === 'passed') notes.push('🤐 No DM sent (passes are silent)');

  await supabase.from('deal_applications').update({
    status, decided_by: interaction.user.id, decided_at: new Date().toISOString(), ...(dealRoomId ? { deal_room_channel_id: dealRoomId } : {}),
  }).eq('id', appId);

  const style = DECISION_STYLE[status];
  const card = EmbedBuilder.from(interaction.message.embeds[0]).setColor(style.color);
  const fields = (card.data.fields || []).filter((f) => f.name !== 'Decision');
  card.setFields(...fields, {
    name: 'Decision',
    value: `${style.label} by <@${interaction.user.id}> <t:${Math.floor(Date.now() / 1000)}:R>${notes.length ? `\n${notes.join('\n')}` : ''}`.slice(0, 1024),
  });
  await interaction.message.edit({
    embeds: [card],
    components: [decisionRow(appId, { status })],
  });
}

// /close-deal
async function cmdCloseDeal(interaction) {
  if (!requireStaff(interaction)) return;
  const ids = parseMessageLink(interaction.options.getString('message_link'));
  if (!ids) return interaction.reply({ content: 'Paste the deal message link: right-click it → Copy Message Link 💕', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  const channel = await interaction.guild.channels.fetch(ids.channelId).catch(() => null);
  const msg = channel ? await channel.messages.fetch(ids.messageId).catch(() => null) : null;
  const btn = msg?.components?.flatMap((r) => r.components).find((c) => c.customId?.startsWith('deal:apply:'));
  if (!btn) return interaction.editReply({ content: "That message isn't a brand deal I posted 🙈" });
  const dealId = btn.customId.split(':')[2];
  await supabase.from('brand_deals').update({ status: 'closed' }).eq('id', dealId);
  const { count } = await supabase.from('deal_applications').select('id', { count: 'exact', head: true }).eq('deal_id', dealId);
  await msg.edit({
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(btn.customId).setLabel('Applications closed').setEmoji('🔒').setStyle(ButtonStyle.Secondary).setDisabled(true),
    )],
  });
  return interaction.editReply({ content: `Closed ✨ That deal got **${count ?? 0}** application${count === 1 ? '' : 's'}.` });
}

// ---------- Custom ticket system ----------
const BUTTON_STYLES = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };
const DEFAULT_WELCOME = "Hey {user}, thanks for reaching out. The Glow Team will be with you shortly. While you wait, share as much detail as you can (screenshots help).";
const panelCache = new Map();

async function getPanel(id) {
  if (panelCache.has(id)) return panelCache.get(id);
  const { data } = await supabase.from('ticket_panels').select('*').eq('id', id).maybeSingle();
  if (data) panelCache.set(id, data);
  return data;
}
function parseQuestions(raw) {
  return String(raw || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5).map((line) => {
    const optional = /\(optional\)/i.test(line);
    const text = line.replace(/\(optional\)/ig, '').trim();
    return { text, required: !optional };
  }).filter((q) => q.text);
}
const questionsToText = (qs) => (qs || []).map((q) => `${q.text}${q.required ? '' : ' (optional)'}`).join('\n');
function parseColor(hex, named) {
  const m = String(hex || '').trim().replace(/^#/, '').match(/^[0-9a-f]{6}$/i);
  if (m) return parseInt(m[0], 16);
  return EMBED_COLORS[named] ?? null;
}
function isSupport(member, panel) {
  if (isStaffMember(member)) return true;
  return !!panel && [panel.support_role_id, panel.extra_role_id].filter(Boolean).some((r) => member.roles.cache.has(r));
}
function panelButton(panel) {
  const b = new ButtonBuilder().setCustomId(`tkt:open:${panel.id}`).setLabel(panel.button_label.slice(0, 80))
    .setStyle(BUTTON_STYLES[panel.button_style] || ButtonStyle.Success);
  if (panel.button_emoji) b.setEmoji(panel.button_emoji);
  return b;
}

// Re-draws a panel message with every ticket type attached to it
async function renderPanelMessage(guild, channelId, messageId) {
  const { data: panels } = await supabase.from('ticket_panels').select('*').eq('message_id', messageId).order('created_at');
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  const msg = channel ? await channel.messages.fetch(messageId).catch(() => null) : null;
  if (!msg) return null;
  if (!panels?.length) { await msg.delete().catch(() => {}); return null; }
  panels.forEach((p) => panelCache.set(p.id, p));
  return msg.edit(buildPanelPayload(panels));
}
function buildPanelPayload(panels) {
  const host = panels[0];
  const embed = new EmbedBuilder()
    .setColor(host.color ?? config.colors.mauve)
    .setTitle(host.title || 'Need help? 💌')
    .setDescription(host.description || 'Tap a button below and our team will be right with you 💕')
    .setFooter({ text: 'Skinfluence • Big goals look good on you.' });
  const rows = [];
  for (let i = 0; i < panels.length && i < 25; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(...panels.slice(i, i + 5).map(panelButton)));
  }
  return { embeds: [embed], components: rows };
}

// /ticket-panel create | edit | list | delete
async function cmdTicketPanel(interaction) {
  if (!requireStaff(interaction)) return;
  if (!supabase) return interaction.reply({ content: 'Tickets need the database connected 🙈', flags: EPHEMERAL });
  const sub = interaction.options.getSubcommand();
  const o = interaction.options;

  if (sub === 'list') {
    await interaction.deferReply({ flags: EPHEMERAL });
    const { data: panels } = await supabase.from('ticket_panels').select('*').order('created_at');
    if (!panels?.length) return interaction.editReply({ content: 'No ticket panels yet. Make one with `/ticket-panel create` 🎫' });
    const lines = panels.map((p) => `${p.button_emoji || '🎫'} **${p.button_label}** · panel in <#${p.channel_id}> · tickets in <#${p.category_id}> · team <@&${p.support_role_id}> · ${p.counter} opened`);
    return interaction.editReply({ embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle('Your ticket panels 🎫').setDescription(lines.join('\n').slice(0, 4000))] });
  }

  if (sub === 'delete') {
    await interaction.deferReply({ flags: EPHEMERAL });
    const panel = await getPanel(o.getString('panel'));
    if (!panel) return interaction.editReply({ content: "I can't find that panel 🙈" });
    await supabase.from('ticket_panels').delete().eq('id', panel.id);
    panelCache.delete(panel.id);
    if (panel.message_id) await renderPanelMessage(interaction.guild, panel.channel_id, panel.message_id);
    return interaction.editReply({ content: `Deleted **${panel.button_label}** ✂️ Any tickets already open from it stay open until closed.` });
  }

  // create / edit: collect settings from options, then open the text editor
  const settings = {};
  const ch = o.getChannel('channel'); if (ch) settings.channel_id = ch.id;
  const cat = o.getChannel('category'); if (cat) settings.category_id = cat.id;
  const role = o.getRole('support_role'); if (role) settings.support_role_id = role.id;
  const extra = o.getRole('extra_role'); if (extra) settings.extra_role_id = extra.id;
  const logCh = o.getChannel('log_channel'); if (logCh) settings.log_channel_id = logCh.id;
  const style = o.getString('button_style'); if (style) settings.button_style = style;
  const emoji = o.getString('button_emoji'); if (emoji !== null) settings.button_emoji = emoji.trim() || null;
  const prefix = o.getString('name_prefix'); if (prefix) settings.name_prefix = prefix.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'ticket';
  const maxOpen = o.getInteger('max_open'); if (maxOpen) settings.max_open = maxOpen;
  const ping = o.getBoolean('ping_support'); if (ping !== null) settings.ping_support = ping;
  const color = parseColor(o.getString('color_hex'), o.getString('color')); if (color !== null) settings.color = color;

  let existing = null;
  let attachTo = null;
  if (sub === 'edit') {
    existing = await getPanel(o.getString('panel'));
    if (!existing) return interaction.reply({ content: "I can't find that panel 🙈", flags: EPHEMERAL });
    delete settings.channel_id; // panels stay where they were posted (delete + recreate to move one)
  } else {
    const link = o.getString('attach_to');
    if (link) {
      attachTo = parseMessageLink(link);
      const { data: host } = attachTo ? await supabase.from('ticket_panels').select('*').eq('message_id', attachTo.messageId).limit(1) : { data: null };
      if (!host?.length) return interaction.reply({ content: "That message isn't a ticket panel I posted. Leave `attach_to` empty to make a new panel.", flags: EPHEMERAL });
      settings.channel_id = host[0].channel_id;
      settings.message_id = host[0].message_id;
    }
  }

  // Is this panel the "host" (owns the embed text)?
  let isHost = !attachTo;
  if (existing?.message_id) {
    const { data: siblings } = await supabase.from('ticket_panels').select('id').eq('message_id', existing.message_id).order('created_at').limit(1);
    isHost = siblings?.[0]?.id === existing.id;
  }
  const key = stash({ sub, settings, panelId: existing?.id, isHost });
  const rows = [];
  if (isHost) {
    rows.push(textRow('title', 'Panel title', { required: true, value: existing?.title || 'Need help? 💌' }));
    rows.push(textRow('description', 'Panel text (what the buttons are for)', {
      style: TextInputStyle.Paragraph, required: true, max: 4000,
      value: existing?.description || 'Tap the button below to open a private ticket with the Glow Team 💕\nWe usually reply within a few hours.',
    }));
  }
  rows.push(textRow('button_label', 'Button label', { required: true, max: 80, value: existing?.button_label, placeholder: 'Open a ticket' }));
  rows.push(textRow('welcome', 'Message inside the ticket ({user} = opener)', {
    style: TextInputStyle.Paragraph, max: 2000, value: existing?.welcome || DEFAULT_WELCOME,
  }));
  rows.push(textRow('questions', 'Questions to ask first (1 per line, max 5)', {
    style: TextInputStyle.Paragraph, max: 1000, value: questionsToText(existing?.questions),
    placeholder: "What's your TikTok handle?\nWhat do you need help with?\nOrder number (optional)",
  }));
  const modal = new ModalBuilder().setCustomId(`tkt:setup:${key}`).setTitle(sub === 'edit' ? 'Edit ticket panel 🎫' : 'New ticket panel 🎫').addComponents(...rows);
  return interaction.showModal(modal);
}

async function submitTicketSetup(interaction, key) {
  const p = pendingForms.get(key);
  if (!p) return interaction.reply({ content: 'That form expired. Run the command again 💕', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  const record = {
    ...p.settings,
    button_label: field(interaction, 'button_label'),
    welcome: field(interaction, 'welcome') || null,
    questions: parseQuestions(field(interaction, 'questions')),
  };
  if (p.isHost) {
    record.title = field(interaction, 'title');
    record.description = field(interaction, 'description');
  }

  try {
    if (p.sub === 'create') {
      if (!record.channel_id || !record.category_id || !record.support_role_id) {
        return interaction.editReply({ content: 'I need a channel, a category and a support role to make a panel 🙈' });
      }
      record.created_by = interaction.user.id;
      const { data: panel, error } = await supabase.from('ticket_panels').insert(record).select('*').single();
      if (error) throw error;
      panelCache.set(panel.id, panel);
      if (panel.message_id) {
        await renderPanelMessage(interaction.guild, panel.channel_id, panel.message_id);
        pendingForms.delete(key);
        return interaction.editReply({ content: `Added **${panel.button_label}** to that panel ✨` });
      }
      const channel = await interaction.guild.channels.fetch(panel.channel_id);
      const msg = await channel.send(buildPanelPayload([panel]));
      await supabase.from('ticket_panels').update({ message_id: msg.id }).eq('id', panel.id);
      panelCache.set(panel.id, { ...panel, message_id: msg.id });
      pendingForms.delete(key);
      return interaction.editReply({
        content: [
          `Your ticket panel is live in <#${panel.channel_id}> 🎫 [Jump to it](${msg.url})`,
          `Tickets open in <#${panel.category_id}> and <@&${panel.support_role_id}> can see them.`,
          '',
          `Want more buttons on the same panel (like "Payments" or "Violations")? Run \`/ticket-panel create\` again with \`attach_to:\` ${msg.url}`,
        ].join('\n'),
      });
    }

    // edit
    const { data: panel, error } = await supabase.from('ticket_panels').update(record).eq('id', p.panelId).select('*').single();
    if (error) throw error;
    panelCache.set(panel.id, panel);
    if (panel.message_id) await renderPanelMessage(interaction.guild, panel.channel_id, panel.message_id);
    pendingForms.delete(key);
    return interaction.editReply({ content: `Updated **${panel.button_label}** ✨ The panel refreshed in <#${panel.channel_id}>.` });
  } catch (err) {
    console.error('[tickets] setup failed', err);
    if (String(err?.message || '').toLowerCase().includes('emoji')) {
      return interaction.editReply({ content: "Discord didn't like that button emoji 🙈 Use a regular emoji like 💌, or a server emoji in the format <:name:id>." });
    }
    return interaction.editReply({ content: postError(err, record.channel_id) });
  }
}

// Opening a ticket
async function ticketOpenButton(interaction, panelId) {
  const panel = await getPanel(panelId);
  if (!panel) return interaction.reply({ content: 'This ticket type was removed. Ping the team if you still need help.', flags: EPHEMERAL });

  const { data: open } = await supabase.from('tickets').select('channel_id').eq('panel_id', panel.id).eq('opener_id', interaction.user.id).eq('status', 'open');
  const live = (open || []).filter((t) => interaction.guild.channels.cache.has(t.channel_id));
  if (live.length >= panel.max_open) {
    return interaction.reply({
      content: `You already have a ticket open. Head to ${live.map((t) => `<#${t.channel_id}>`).join(', ')} and we'll take care of you there.`,
      flags: EPHEMERAL,
    });
  }
  if (panel.questions?.length) {
    const modal = new ModalBuilder().setCustomId(`tkt:answers:${panel.id}`).setTitle(trunc(panel.button_label, 45))
      .addComponents(...panel.questions.map((q, i) => {
        const label = q.text.length > 45 ? `${q.text.slice(0, 42)}...` : q.text;
        return textRow(`q${i}`, label, { style: TextInputStyle.Paragraph, required: q.required, max: 1000, placeholder: q.text.length > 45 ? q.text.slice(0, 100) : undefined });
      }));
    return interaction.showModal(modal);
  }
  await interaction.deferReply({ flags: EPHEMERAL });
  return createTicket(interaction, panel, []);
}

async function submitTicketAnswers(interaction, panelId) {
  const panel = await getPanel(panelId);
  if (!panel) return interaction.reply({ content: 'This ticket type was removed.', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  const answers = (panel.questions || []).map((q, i) => ({ q: q.text, a: field(interaction, `q${i}`) }));
  return createTicket(interaction, panel, answers);
}

async function createTicket(interaction, panel, answers) {
  const { guild, user } = interaction;
  const number = (panel.counter || 0) + 1;
  await supabase.from('ticket_panels').update({ counter: number }).eq('id', panel.id);
  panelCache.set(panel.id, { ...panel, counter: number });

  const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
    { id: user.id, allow },
    { id: interaction.client.user.id, allow: [...allow, P.ManageChannels, P.ManageMessages] },
    { id: panel.support_role_id, allow: [...allow, P.ManageMessages] },
  ];
  if (panel.extra_role_id) overwrites.push({ id: panel.extra_role_id, allow: [...allow, P.ManageMessages] });
  if (config.staffRoleId && ![panel.support_role_id, panel.extra_role_id].includes(config.staffRoleId)) {
    overwrites.push({ id: config.staffRoleId, allow: [...allow, P.ManageMessages] });
  }
  if (panel.staff_context) {
    for (const id of staffContextRoleIds(guild, panel)) {
      if (!overwrites.some((o) => o.id === id)) overwrites.push({ id, allow: [...allow, P.ManageMessages] });
    }
    overwrites.forEach((o) => { if (o.allow && o.id !== user.id) o.allow.push(P.SendMessagesInThreads); });
    overwrites.find((o) => o.id === interaction.client.user.id)?.allow.push(P.CreatePrivateThreads);
  }
  const safeUser = user.username.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'creator';
  let channel;
  try {
    channel = await guild.channels.create({
      name: `${panel.name_prefix}-${String(number).padStart(3, '0')}-${safeUser}`.slice(0, 95),
      type: ChannelType.GuildText,
      parent: panel.category_id,
      topic: `${panel.button_label} • opened by ${user.username}`,
      permissionOverwrites: overwrites,
    });
  } catch (err) {
    console.error('[tickets] create failed', err);
    return interaction.editReply({ content: "I couldn't open your ticket 🙈 Our team has been notified, please ping them in the meantime." });
  }
  await supabase.from('tickets').insert({ panel_id: panel.id, channel_id: channel.id, opener_id: user.id, number, answers });

  const embed = new EmbedBuilder()
    .setColor(panel.color ?? config.colors.mauve)
    .setTitle(`${panel.button_emoji ? `${panel.button_emoji} ` : ''}${panel.button_label} #${String(number).padStart(3, '0')}`)
    .setDescription((panel.welcome || DEFAULT_WELCOME).replace(/\{user\}/g, `<@${user.id}>`))
    .setFooter({ text: 'Skinfluence • Big goals look good on you.' })
    .setTimestamp();
  if (!panel.staff_context) for (const { q, a } of answers) if (a) embed.addFields({ name: q.slice(0, 256), value: a.slice(0, 1024) });
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('tkt:claim').setLabel('Claim').setEmoji('🙋‍♀️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('tkt:close').setLabel('Close ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger),
  );
  const mentions = [`<@${user.id}>`];
  if (panel.ping_support) mentions.push(`<@&${panel.support_role_id}>`);
  await channel.send({
    content: mentions.join(' '),
    embeds: [embed],
    components: [controls],
    allowedMentions: { users: [user.id], roles: panel.ping_support ? [panel.support_role_id] : [] },
  });

  if (panel.staff_context) postStaffContext(channel, panel, user, number, answers).catch((e) => console.error('[tickets] staff context failed', e.message));

  const logId = panel.log_channel_id || config.logChannelId;
  const logCh = logId ? guild.channels.cache.get(logId) : null;
  if (logCh) logCh.send({ content: `🎫 <@${user.id}> opened **${panel.button_label}** #${number} → <#${channel.id}>`, allowedMentions: { parse: [] } }).catch(() => {});

  return interaction.editReply({
    embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle('Your ticket is open 💌')
      .setDescription(`👉 **Head to <#${channel.id}>**. It's private, just you and the Glow Team.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('Take me there').setEmoji('💖').setStyle(ButtonStyle.Link).setURL(channelUrl(guild.id, channel.id)),
    )],
  });
}

// Staff-only ticket context: a private thread inside the ticket that the creator can't see.
// Only runs for panels with staff_context = true (main #open-a-ticket panel).
const STAFF_CONTEXT_ROLE_NAMES = ['glow guide', 'glow guardian'];
function staffContextRoleIds(guild, panel) {
  const ids = new Set([panel.support_role_id, panel.extra_role_id].filter(Boolean));
  guild.roles.cache.forEach((r) => {
    const n = r.name.toLowerCase();
    if (STAFF_CONTEXT_ROLE_NAMES.some((k) => n.includes(k))) ids.add(r.id);
  });
  return [...ids];
}
async function postStaffContext(channel, panel, user, number, answers) {
  const guild = channel.guild;
  const num = String(number).padStart(3, '0');
  const thread = await channel.threads.create({
    name: `🔒 team-notes-${num}`,
    type: ChannelType.PrivateThread,
    invitable: false,
    autoArchiveDuration: 10080,
    reason: `Team-only context for ticket #${num}`,
  });
  await guild.members.fetch().catch(() => {});
  const staff = new Set();
  for (const id of staffContextRoleIds(guild, panel)) {
    guild.roles.cache.get(id)?.members.forEach((m) => { if (!m.user.bot && m.id !== user.id) staff.add(m.id); });
  }
  for (const id of staff) await thread.members.add(id).catch(() => {});
  const filled = (answers || []).filter((x) => x.a);
  const embed = new EmbedBuilder()
    .setColor(panel.color ?? config.colors.mauve)
    .setTitle(`📋 Why ${user.username} opened #${num}`)
    .setDescription(filled.length ? filled.map(({ q, a }) => `**${q}**\n${a}`).join('\n\n').slice(0, 4000) : '_No details submitted._')
    .addFields(
      { name: 'Creator', value: `<@${user.id}>`, inline: true },
      { name: 'Ticket', value: `<#${channel.id}>`, inline: true },
    )
    .setFooter({ text: "Team only • the creator can't see this thread" })
    .setTimestamp();
  await thread.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

// Inside a ticket
async function ticketFromChannel(channelId) {
  const { data } = await supabase.from('tickets').select('*').eq('channel_id', channelId).eq('status', 'open').maybeSingle();
  if (!data) return { ticket: null, panel: null };
  return { ticket: data, panel: data.panel_id ? await getPanel(data.panel_id) : null };
}

async function claimTicket(interaction) {
  const { ticket, panel } = await ticketFromChannel(interaction.channel.id);
  if (!ticket) return interaction.reply({ content: 'This isn\'t an open ticket 🙈', flags: EPHEMERAL });
  if (!isSupport(interaction.member, panel)) return interaction.reply({ content: 'Only the Glow Team can claim tickets.', flags: EPHEMERAL });
  if (ticket.claimed_by) return interaction.reply({ content: `<@${ticket.claimed_by}> already has this one 💕`, flags: EPHEMERAL });
  await supabase.from('tickets').update({ claimed_by: interaction.user.id }).eq('id', ticket.id);
  if (interaction.isButton()) {
    const rows = interaction.message.components.map((r) => ActionRowBuilder.from(r));
    rows.forEach((r) => r.components.forEach((c) => {
      if (c.data.custom_id === 'tkt:claim') c.setDisabled(true).setLabel(`Claimed by ${interaction.member.displayName}`.slice(0, 80));
    }));
    await interaction.message.edit({ components: rows }).catch(() => {});
  }
  return interaction.reply({ content: `🙋‍♀️ <@${interaction.user.id}> has got you, <@${ticket.opener_id}>! 💕`, allowedMentions: { users: [ticket.opener_id] } });
}

async function closeTicketButton(interaction) {
  const { ticket, panel } = await ticketFromChannel(interaction.channel.id);
  if (!ticket) return interaction.reply({ content: 'This isn\'t an open ticket 🙈', flags: EPHEMERAL });
  if (ticket.opener_id !== interaction.user.id && !isSupport(interaction.member, panel)) {
    return interaction.reply({ content: 'Only the person who opened this or the Glow Team can close it 💅', flags: EPHEMERAL });
  }
  const modal = new ModalBuilder().setCustomId('tkt:closemodal').setTitle('Close this ticket 🔒')
    .addComponents(textRow('reason', 'Reason (optional)', { style: TextInputStyle.Paragraph, max: 500, placeholder: 'Resolved! Sample re-shipped 📦' }));
  return interaction.showModal(modal);
}

async function buildTranscript(channel) {
  const all = [];
  let before;
  for (let i = 0; i < 10; i++) {
    const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch?.size) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  all.reverse();
  return all.map((m) => {
    const time = m.createdAt.toISOString().replace('T', ' ').slice(0, 16);
    const embeds = m.embeds.map((e) => ` [embed: ${e.title || ''}${e.description ? ` ${e.description.slice(0, 300)}` : ''}${(e.fields || []).map((f) => ` | ${f.name}: ${f.value}`).join('')}]`).join('');
    const files = m.attachments.size ? ` [files: ${[...m.attachments.values()].map((a) => a.url).join(' ')}]` : '';
    return `[${time} UTC] ${m.author.username}: ${m.content || ''}${embeds}${files}`;
  }).join('\n');
}

async function closeTicketFlow(interaction, reason) {
  await interaction.deferReply();
  const { ticket, panel } = await ticketFromChannel(interaction.channel.id);
  if (!ticket) return interaction.editReply({ content: 'This isn\'t an open ticket 🙈' });
  if (ticket.opener_id !== interaction.user.id && !isSupport(interaction.member, panel)) {
    return interaction.editReply({ content: 'Only the person who opened this or the Glow Team can close it 💅' });
  }
  await supabase.from('tickets').update({
    status: 'closed', close_reason: reason || null, closed_by: interaction.user.id, closed_at: new Date().toISOString(),
  }).eq('id', ticket.id);

  const transcript = await buildTranscript(interaction.channel);
  const label = panel?.button_label || 'Ticket';
  const minutes = Math.round((Date.now() - new Date(ticket.created_at).getTime()) / 60000);
  const duration = minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.round(minutes / 60)} hr` : `${Math.round(minutes / 1440)} days`;
  const summary = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setTitle(`🔒 ${label} #${String(ticket.number || 0).padStart(3, '0')} closed`)
    .addFields(
      { name: 'Opened by', value: `<@${ticket.opener_id}>`, inline: true },
      { name: 'Closed by', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Claimed by', value: ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Nobody', inline: true },
      { name: 'Open for', value: duration, inline: true },
      { name: 'Reason', value: reason || 'No reason given', inline: false },
    )
    .setTimestamp();
  const logId = panel?.log_channel_id || config.logChannelId;
  const logCh = logId ? interaction.guild.channels.cache.get(logId) : null;
  if (logCh) {
    await logCh.send({
      embeds: [summary],
      files: [{ attachment: Buffer.from(transcript || '(empty)', 'utf8'), name: `${interaction.channel.name}.txt` }],
      allowedMentions: { parse: [] },
    }).catch((e) => console.error('[tickets] transcript failed', e.message));
  }
  const opener = await interaction.client.users.fetch(ticket.opener_id).catch(() => null);
  opener?.send({
    embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle(`Your ${label} ticket is closed 💕`)
      .setDescription(`${reason ? `**Note from the team:** ${reason}\n\n` : ''}Need anything else? Open a new ticket anytime ✨`)],
  }).catch(() => {});

  await interaction.editReply({ content: `Closing this ticket in 5 seconds 🔒${reason ? `\n**Reason:** ${reason}` : ''}\nSee you around 👋` });
  setTimeout(() => interaction.channel.delete('Ticket closed').catch(() => {}), 5000);
}

// /ticket add | remove | rename | claim | close
async function cmdTicket(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === 'close') return closeTicketFlow(interaction, interaction.options.getString('reason'));
  if (sub === 'claim') return claimTicket(interaction);
  const { ticket, panel } = await ticketFromChannel(interaction.channel.id);
  if (!ticket) return interaction.reply({ content: 'Run this inside an open ticket 🎫', flags: EPHEMERAL });
  if (!isSupport(interaction.member, panel)) return interaction.reply({ content: 'This one is for the Glow Team only 💅', flags: EPHEMERAL });
  if (sub === 'add') {
    const target = interaction.options.getUser('user');
    await interaction.channel.permissionOverwrites.edit(target.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true });
    return interaction.reply({ content: `Added <@${target.id}> to the ticket 💕`, allowedMentions: { users: [target.id] } });
  }
  if (sub === 'remove') {
    const target = interaction.options.getUser('user');
    if (target.id === ticket.opener_id) return interaction.reply({ content: "You can't remove the person who opened the ticket.", flags: EPHEMERAL });
    await interaction.channel.permissionOverwrites.delete(target.id).catch(() => {});
    return interaction.reply({ content: `Removed <@${target.id}> from the ticket ✂️`, allowedMentions: { parse: [] } });
  }
  if (sub === 'rename') {
    const name = interaction.options.getString('name').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').slice(0, 95);
    await interaction.channel.setName(name);
    return interaction.reply({ content: `Renamed to **#${name}** ✏️`, flags: EPHEMERAL });
  }
}

async function panelAutocomplete(interaction) {
  const q = String(interaction.options.getFocused() || '').toLowerCase();
  const { data } = await supabase.from('ticket_panels').select('id,button_label,channel_id').order('created_at');
  const choices = await Promise.all((data || []).map(async (p) => {
    const ch = interaction.guild.channels.cache.get(p.channel_id);
    return { name: `${p.button_label} (#${ch?.name || 'deleted-channel'})`.slice(0, 100), value: p.id };
  }));
  return interaction.respond(choices.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 25));
}

// ---------- Tiers (shared language across the server) ----------
function tierFor(gmv) {
  const g = Number(gmv) || 0;
  if (g >= 15000) return { name: 'Main Character', emoji: '👑' };
  if (g >= 5000) return { name: 'It Girl', emoji: '💅' };
  if (g >= 1000) return { name: 'Rising Glow', emoji: '✨' };
  return { name: 'Glow Girl', emoji: '🎀' };
}
const bestGmv = (creator) => (creator?.gmv_30d_fastmoss != null ? Number(creator.gmv_30d_fastmoss) : Number(creator?.gmv_30d_reported) || 0);
const STATUS_EMOJI = { pending: '🕊️ Pending', approved: '👑 Approved', floater: '🎀 Floater', waitlisted: '⏳ Waitlisted', passed: '🤍 Passed' };
const ts = (d, style = 'D') => (d ? `<t:${Math.floor(new Date(d).getTime() / 1000)}:${style}>` : '—');

// ---------- Onboarding event (who tapped Interested) ----------
const onboardingEventId = () => (String(config.onboardingCallUrl).match(/events\/\d+\/(\d+)/) || [])[1] || null;
let onboardingSubs = { at: 0, ids: new Set(), event: null };

async function refreshOnboardingSubs(guild, maxAgeMs = 30 * 60 * 1000) {
  if (Date.now() - onboardingSubs.at < maxAgeMs) return onboardingSubs;
  const eventId = onboardingEventId();
  if (!eventId) return onboardingSubs;
  const event = await guild.scheduledEvents.fetch(eventId).catch(() => null);
  if (!event) return onboardingSubs;
  const ids = new Set();
  let after;
  for (let i = 0; i < 50; i++) {
    const page = await event.fetchSubscribers({ limit: 100, after }).catch(() => null);
    if (!page?.size) break;
    page.forEach((_, id) => ids.add(id));
    after = page.lastKey();
    if (page.size < 100) break;
  }
  onboardingSubs = { at: Date.now(), ids, event };
  return onboardingSubs;
}

// ---------- /creator + "Creator card" right-click ----------
async function buildCreatorCard(guild, userId) {
  const member = await guild.members.fetch(userId).catch(() => null);
  const [{ data: creator }, accounts, { data: apps }, { data: tickets }, { data: nudges }] = await Promise.all([
    supabase.from('creators').select('*').eq('discord_id', userId).maybeSingle(),
    getAccounts(userId).catch(() => []),
    supabase.from('deal_applications').select('status, created_at, brand_deals(title)').eq('discord_id', userId).order('created_at', { ascending: false }).limit(10),
    supabase.from('tickets').select('number, status, created_at, ticket_panels(button_label)').eq('opener_id', userId).order('created_at', { ascending: false }).limit(5),
    supabase.from('nudges').select('kind, sent_at').eq('discord_id', userId),
  ]);
  const subs = await refreshOnboardingSubs(guild);
  const displayName = creator?.full_name || member?.displayName || 'Unknown';

  if (!creator) {
    const embed = new EmbedBuilder()
      .setColor(config.colors.nude ?? 0xe7c9bd)
      .setTitle(`${displayName} · not verified yet 🕊️`)
      .setDescription(member ? `<@${userId}> joined ${ts(member.joinedAt, 'R')} but hasn't verified.` : "She's not in the server.")
      .addFields({ name: 'Nudges sent', value: nudges?.length ? nudges.map((n) => `${n.kind === 'verify24' ? '24h' : n.kind === 'verify72' ? '72h' : 'Onboarding'} · ${ts(n.sent_at, 'R')}`).join('\n') : 'None yet' })
      .setFooter({ text: 'Skinfluence • Creator card' });
    if (member) embed.setThumbnail(member.displayAvatarURL());
    return { embeds: [embed], components: [] };
  }

  const gmv = bestGmv(creator);
  const tier = tierFor(gmv);
  const growiCard = creator.gmv_30d_fastmoss == null
    ? await growiGmvFor(accounts.length ? accounts.map((a) => a.tiktok_handle) : [creator.tiktok_handle].filter(Boolean), member?.user?.username || creator.discord_username).catch(() => null)
    : null;
  const accountLines = accounts.length
    ? accounts.map((a) => `${a.is_primary ? '⭐' : '🎀'} [@${a.tiktok_handle}](https://www.tiktok.com/@${a.tiktok_handle}) · ${fmAccountLabel(a.gmv_28d_fastmoss != null ? { status: 'found', stats: { gmv28: Number(a.gmv_28d_fastmoss) } } : { status: a.fm_status, suggestion: a.fm_suggestion && a.fm_suggestion !== '-' ? a.fm_suggestion : null })}`).join('\n')
    : creator.tiktok_handle ? `⭐ [@${creator.tiktok_handle}](https://www.tiktok.com/@${creator.tiktok_handle})` : 'None on file';
  const dealLines = apps?.length
    ? apps.map((a) => `${STATUS_EMOJI[a.status] || a.status} · ${trunc(a.brand_deals?.title || 'Deleted deal', 40)} · ${ts(a.created_at, 'd')}`).join('\n')
    : 'No applications yet';
  const ticketLines = tickets?.length
    ? tickets.map((t) => `${t.status === 'open' ? '🟢' : '⚪'} ${t.ticket_panels?.button_label || 'Ticket'} #${String(t.number || 0).padStart(3, '0')} · ${ts(t.created_at, 'd')}`).join('\n')
    : 'None';
  const onboarding = subs.ids.has(userId) ? '✅ Tapped Interested' : nudges?.some((n) => n.kind === 'onboarding') ? '💌 Nudged, not Interested yet' : '➖ Not Interested yet';

  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(`${tier.emoji} ${displayName} · ${tier.name}`)
    .setDescription(`<@${userId}>${member ? '' : ' · ⚠️ no longer in the server'}`)
    .addFields(
      { name: 'TikTok accounts', value: accountLines.slice(0, 1024), inline: false },
      { name: 'FastMoss 28d GMV', value: creator.gmv_30d_fastmoss != null ? `${usd(creator.gmv_30d_fastmoss)}${accounts.length > 1 ? ' (all accounts)' : ''}` : (growiCard ? `Not on FastMoss\nGrowi 30d: ${usd(growiCard.gmv_30d)}` : accounts.some((a) => a.fm_status === 'error') ? 'FastMoss was down, rechecking' : accounts.some((a) => a.fm_status === 'not_tracked') ? 'Not tracked by FastMoss' : 'Not checked yet'), inline: true },
      { name: 'Reported at signup', value: creator.gmv_30d_reported != null ? usd(creator.gmv_30d_reported) : '—', inline: true },
      { name: 'Phone', value: creator.contact_type === 'phone' && creator.contact_value ? creator.contact_value : 'Not on file', inline: true },
      { name: 'Verified', value: ts(creator.verified_at), inline: true },
      { name: 'Joined server', value: member ? ts(member.joinedAt) : '—', inline: true },
      { name: 'Onboarding call', value: onboarding, inline: true },
      { name: `Brand deals (${apps?.length || 0})`, value: dealLines.slice(0, 1024), inline: false },
      { name: `Tickets (${tickets?.length || 0})`, value: ticketLines.slice(0, 1024), inline: false },
    )
    .setFooter({ text: 'Skinfluence • Creator card · team only' });
  if (member) embed.setThumbnail(member.displayAvatarURL());
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`crt:refresh:${userId}`).setLabel('Refresh GMV').setEmoji('🔄').setStyle(ButtonStyle.Secondary).setDisabled(!accounts.length || !env.FASTMOSS_API_KEY),
  );
  return { embeds: [embed], components: [row] };
}

async function cmdCreator(interaction, userId) {
  if (!requireStaff(interaction)) return;
  await interaction.deferReply({ flags: EPHEMERAL });
  return interaction.editReply(await buildCreatorCard(interaction.guild, userId));
}

async function refreshCreatorCard(interaction, userId) {
  if (!isStaffMember(interaction.member)) return interaction.reply({ content: 'This one is for the Skinfluence team only.', flags: EPHEMERAL });
  await interaction.deferUpdate();
  const accounts = await getAccounts(userId).catch(() => []);
  for (const a of accounts.slice(0, 5)) {
    await lookupAccount(userId, a.tiktok_handle, () => { rollDay(); usage.global += 1; }, { fresh: true, suggest: true });
  }
  return interaction.editReply(await buildCreatorCard(interaction.guild, userId));
}

// ---------- /export ----------
const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function cmdExport(interaction) {
  if (!requireStaff(interaction)) return;
  await interaction.deferReply({ flags: EPHEMERAL });
  const o = interaction.options;
  const minGmv = o.getInteger('min_gmv') ?? 0;
  const tierPick = o.getString('tier');
  const dealId = o.getString('deal');
  const dealStatus = o.getString('deal_status') || 'any';
  const onboardingPick = o.getString('onboarding') || 'any';

  const [{ data: creators }, { data: accounts }, { data: apps }] = await Promise.all([
    supabase.from('creators').select('*').order('verified_at', { ascending: false }),
    supabase.from('creator_accounts').select('discord_id, tiktok_handle, is_primary'),
    supabase.from('deal_applications').select('discord_id, deal_id, status'),
  ]);
  const subs = await refreshOnboardingSubs(interaction.guild);
  const tierMin = { glow: 0, rising: 1000, it: 5000, main: 15000 }[tierPick];

  let rows = (creators || []).filter((c) => bestGmv(c) >= minGmv);
  if (tierMin !== undefined) rows = rows.filter((c) => bestGmv(c) >= tierMin);
  if (onboardingPick === 'interested') rows = rows.filter((c) => subs.ids.has(c.discord_id));
  if (onboardingPick === 'not_interested') rows = rows.filter((c) => !subs.ids.has(c.discord_id));
  let dealTitle = null;
  if (dealId) {
    const { data: deal } = await supabase.from('brand_deals').select('title').eq('id', dealId).maybeSingle();
    dealTitle = deal?.title || 'that deal';
    const matching = new Map((apps || []).filter((a) => a.deal_id === dealId && (dealStatus === 'any' || a.status === dealStatus)).map((a) => [a.discord_id, a.status]));
    rows = rows.filter((c) => matching.has(c.discord_id)).map((c) => ({ ...c, _dealStatus: matching.get(c.discord_id) }));
  }
  if (!rows.length) return interaction.editReply({ content: 'No creators match those filters. Try loosening them.' });

  const header = ['name', 'discord_username', 'discord_id', 'main_tiktok', 'all_tiktok_accounts', 'phone', 'tier', 'fastmoss_gmv_28d', 'reported_gmv_30d', 'verified_at', 'onboarding_interested', 'deals_applied', 'deals_approved'];
  if (dealId) header.push('deal_status');
  const lines = rows.map((c) => {
    const mine = (accounts || []).filter((a) => a.discord_id === c.discord_id).sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
    const myApps = (apps || []).filter((a) => a.discord_id === c.discord_id);
    const cells = [
      c.full_name, c.discord_username, c.discord_id,
      mine[0]?.tiktok_handle || c.tiktok_handle, mine.map((a) => a.tiktok_handle).join(' '),
      c.contact_type === 'phone' ? c.contact_value : '', tierFor(bestGmv(c)).name,
      c.gmv_30d_fastmoss ?? '', c.gmv_30d_reported ?? '', c.verified_at ? c.verified_at.slice(0, 10) : '',
      subs.ids.has(c.discord_id) ? 'yes' : 'no', myApps.length, myApps.filter((a) => a.status === 'approved').length,
    ];
    if (dealId) cells.push(c._dealStatus);
    return cells.map(csvCell).join(',');
  });
  const csv = [header.join(','), ...lines].join('\n');
  const filters = [
    minGmv ? `GMV ≥ ${usd(minGmv)}` : null,
    tierPick ? `tier: ${{ glow: 'Glow Girl+', rising: 'Rising Glow+', it: 'It Girl+', main: 'Main Character' }[tierPick]}` : null,
    dealTitle ? `applied to ${dealTitle}${dealStatus !== 'any' ? ` (${dealStatus})` : ''}` : null,
    onboardingPick !== 'any' ? `onboarding: ${onboardingPick.replace('_', ' ')}` : null,
  ].filter(Boolean).join(' · ') || 'all verified creators';
  await log(interaction.guild, { content: `📤 <@${interaction.user.id}> exported ${rows.length} creators (${filters})`, allowedMentions: { parse: [] } });
  return interaction.editReply({
    content: `Here's your list 💅 **${rows.length}** creators · ${filters}\nIt includes phone numbers, so keep it inside the team 🔒`,
    files: [{ attachment: Buffer.from(csv, 'utf8'), name: `skinfluence-creators-${new Date().toISOString().slice(0, 10)}.csv` }],
  });
}

// ---------- /unverified: team-only count + CSV of members who haven't verified ----------
async function cmdUnverified(interaction) {
  if (!requireStaff(interaction)) return;
  await interaction.deferReply({ flags: EPHEMERAL });
  const onlyOld = interaction.options.getBoolean('over_24h_only') || false;
  const guild = interaction.guild;
  const members = await guild.members.fetch();
  const now = Date.now();
  const [{ data: profs }, { data: startedRows }] = await Promise.all([
    supabase.from('creators').select('discord_id').not('verified_at', 'is', null),
    supabase.from('discord_members').select('discord_id').not('verify_started_at', 'is', null),
  ]);
  const verifiedIds = new Set((profs || []).map((r) => r.discord_id));
  const startedIds = new Set((startedRows || []).map((r) => String(r.discord_id)));
  const all = [...members.values()]
    .filter((m) => !m.user.bot && !verifiedIds.has(m.id) && !isStaffMember(m))
    .map((m) => ({
      m,
      hours: Math.floor((now - (m.joinedTimestamp || now)) / (3600 * 1000)),
      started: startedIds.has(m.id),
    }))
    .sort((a, b) => b.hours - a.hours);
  const over24 = all.filter((x) => x.hours >= 24);
  const rows = onlyOld ? over24 : all;
  const summary = [
    `**${all.length}** unverified members in the server`,
    `**${over24.length}** unverified for 24h+`,
    `**${all.filter((x) => x.started).length}** started verifying but didn't finish`,
  ].join('\n');
  if (!rows.length) return interaction.editReply({ content: summary });
  const header = ['discord_username', 'display_name', 'discord_id', 'joined_at', 'hours_since_join', 'unverified_24h_plus', 'started_verifying'];
  const lines = rows.map(({ m, hours, started }) => [
    m.user.username, m.displayName, m.id, m.joinedAt ? m.joinedAt.toISOString() : '', hours, hours >= 24 ? 'yes' : 'no', started ? 'yes' : 'no',
  ].map(csvCell).join(','));
  const csv = [header.join(','), ...lines].join('\n');
  return interaction.editReply({
    content: `${summary}\n\nCSV: ${rows.length} ${onlyOld ? 'members unverified 24h+' : 'unverified members'}, longest waiting first.`,
    files: [{ attachment: Buffer.from(csv, 'utf8'), name: `skinfluence-unverified-${new Date().toISOString().slice(0, 10)}.csv` }],
  });
}

async function dealAutocomplete(interaction) {
  const q = String(interaction.options.getFocused() || '').toLowerCase();
  const { data } = await supabase.from('brand_deals').select('id, title, status').order('created_at', { ascending: false }).limit(50);
  return interaction.respond((data || [])
    .filter((d) => d.title.toLowerCase().includes(q))
    .slice(0, 25)
    .map((d) => ({ name: `${d.status === 'open' ? '🟢' : '🔒'} ${d.title}`.slice(0, 100), value: d.id })));
}

// ---------- Nudges: people who stall ----------
const HOUR = 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function verifyNudge(member, kind, openDeals, started) {
  const name = member.user.globalName || member.user.username;
  const button = new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('💖')
    .setLabel(started ? 'Finish verifying' : 'Verify me')
    .setURL(channelUrl(member.guild.id, config.startHereChannelId));
  const dealsLine = openDeals > 0
    ? `There ${openDeals === 1 ? 'is **1 brand deal**' : `are **${openDeals} brand deals**`} open right now, and verified creators can apply.`
    : 'Brand deals, PR packages and creator challenges open up once you verify.';
  const embed = kind === 'verify24'
    ? new EmbedBuilder().setColor(config.colors.mauve)
      .setTitle(`Your spot is saved, ${name} 💌`)
      .setDescription([
        started ? "You started verifying but didn't quite finish." : "You joined Skinfluence but haven't verified yet.",
        '',
        dealsLine,
        '',
        'It takes about a minute.',
      ].join('\n'))
    : new EmbedBuilder().setColor(config.colors.mocha)
      .setTitle('One last reminder 🕊️')
      .setDescription([
        `Hi ${name}, here's what's been happening in Skinfluence this week.`,
        '',
        dealsLine,
        '',
        "Whenever you're ready, verification takes about a minute. This is my last reminder.",
      ].join('\n'));
  embed.setFooter({ text: 'Skinfluence • Pretty ambitious.' });
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)] };
}

let nudgeRunning = false;
async function runNudges(guild) {
  if (!supabase || nudgeRunning) return;
  nudgeRunning = true;
  try {
    const now = Date.now();
    const [{ data: sent }, { count: openDeals }, members, { data: profs }, { data: startedRows }] = await Promise.all([
      supabase.from('nudges').select('discord_id, kind'),
      supabase.from('brand_deals').select('id', { count: 'exact', head: true }).eq('status', 'open'),
      guild.members.fetch(),
      supabase.from('creators').select('discord_id').not('verified_at', 'is', null),
      supabase.from('discord_members').select('discord_id').not('verify_started_at', 'is', null),
    ]);
    const verifiedIds = new Set((profs || []).map((r) => r.discord_id));
    const startedIds = new Set((startedRows || []).map((r) => String(r.discord_id)));
    const already = new Set((sent || []).map((r) => `${r.discord_id}:${r.kind}`));
    const stats = { verify24: 0, verify72: 0, onboarding: 0 };
    const record = async (id, kind, delivered) => {
      await supabase.from('nudges').insert({ discord_id: id, kind, delivered }).then(() => {}, () => {});
      already.add(`${id}:${kind}`);
      if (delivered) stats[kind] += 1;
    };

    // 1. Joined but never verified (24h, then 72h; only recent joiners)
    for (const m of members.values()) {
      if (m.user.bot || verifiedIds.has(m.id) || isStaffMember(m)) continue;
      const age = now - (m.joinedTimestamp || now);
      if (age > 14 * 24 * HOUR) continue;
      let kind = null;
      if (age >= 72 * HOUR && !already.has(`${m.id}:verify72`)) kind = 'verify72';
      else if (age >= 24 * HOUR && age < 72 * HOUR && !already.has(`${m.id}:verify24`)) kind = 'verify24';
      if (!kind) continue;
      const ok = await m.send(verifyNudge(m, kind, openDeals || 0, startedIds.has(m.id))).then(() => true).catch(() => false);
      await record(m.id, kind, ok);
      await sleep(1500);
    }

    // 2. Verified 24h+ ago but never tapped Interested on the onboarding call
    const subs = await refreshOnboardingSubs(guild, 0);
    if (subs.event) {
      const { data: recent } = await supabase.from('creators').select('discord_id, full_name, verified_at')
        .lte('verified_at', new Date(now - 24 * HOUR).toISOString())
        .gte('verified_at', new Date(now - 30 * 24 * HOUR).toISOString());
      const glowKnown = await glowKnownIds();
      for (const c of recent || []) {
        if (subs.ids.has(c.discord_id) || glowKnown.has(c.discord_id) || already.has(`${c.discord_id}:onboarding`)) continue;
        const m = members.get(c.discord_id);
        if (!m || isStaffMember(m)) continue;
        const ok = await m.send(onboardingNudge(m, c, subs.event)).then(() => true).catch(() => false);
        await record(c.discord_id, 'onboarding', ok);
        await sleep(1500);
      }
    }

    const total = stats.verify24 + stats.verify72 + stats.onboarding;
    if (total) {
      await log(guild, {
        content: `💌 Nudges sent: ${stats.verify24} at 24h · ${stats.verify72} at 72h (still unverified) · ${stats.onboarding} onboarding call reminders`,
      });
    }
  } catch (err) {
    console.error('[nudges] run failed', err);
  } finally {
    nudgeRunning = false;
  }
}

// ---------- Engagement drops in #yap ----------
const DROP_TZ = env.DROP_TIMEZONE || 'America/New_York';
const DROP_START_HOUR = Number(env.DROP_START_HOUR || 12); // local time window for posting
const DROP_END_HOUR = Number(env.DROP_END_HOUR || 19);
const MIN = 60 * 1000;

const FINISH_PROMPTS = [
  "The product I'd sell even if they didn't pay me is ______",
  'The first video that ever made me money was about ______',
  "The brand I'm manifesting a deal with is ______",
  "The skincare step I'll never skip, even at 2am, is ______",
  'The best comment I ever got on a video was ______',
  "The one thing I'd tell myself on day one of TikTok Shop is ______",
  "The product that flopped for me but I still swear by is ______",
  'My go-to hook when I have zero ideas is ______',
];
const CONFESSIONS = [
  "🚨 Confession time. What's the weirdest reason TikTok ever flagged your video?\nDrop it below so nobody else in here gets hit by the same thing. We protect each other's accounts in this house 🤍",
  "🚨 Confession time. What's the one mistake that cost you a video (or a whole week of sales)?\nShare it so nobody else here repeats it. We protect each other's accounts in this house 🤍",
  "🚨 Confession time. What's a violation you appealed and actually WON?\nShare how you did it. That's useful for everyone in here 🤍",
];
// Policy facts: keep these accurate. Review with the team before adding new ones.
const TRUE_FALSE = [
  { key: 'acne-claim', q: 'Saying "this cleared my acne" can get your video flagged.',
    a: "**TRUE** ✅ It reads as a health claim. Talk about what you see instead, like \"my skin looks so much clearer\" 💕" },
  { key: 'fda-approved', q: 'Calling a skincare product "FDA approved" is totally fine if the brand says so.',
    a: "**FALSE** 🙅‍♀️ Cosmetics aren't FDA approved, so that claim can get you flagged even if the brand uses it. Best to skip it." },
  { key: 'off-platform', q: 'In a Shop video, it\'s fine to say "it\'s cheaper on Amazon, link in bio."',
    a: '**FALSE** 🙅‍♀️ Sending buyers off TikTok in a Shop video is a fast way to get a violation. Keep every sale on the yellow basket 🛒' },
  { key: 'fake-discount', q: "Mentioning a discount that isn't actually live can get your video flagged.",
    a: '**TRUE** ✅ Prices and deals in your video have to match what buyers see at checkout. Double-check before you post 💅' },
  { key: 'price-match', q: "If the price in your video doesn't match the listing, nothing happens.",
    a: "**FALSE** 🙅‍♀️ Mismatched pricing reads as misleading. Say \"check the price in the basket\" if you're not sure it'll stay the same ✨" },
  { key: 'guaranteed-results', q: 'Promising "guaranteed results in 7 days" is a safe way to boost conversions.',
    a: "**FALSE** 🙅‍♀️ Guarantees and exaggerated results are a classic violation. Share YOUR experience instead: \"after a week, here's what I noticed\" 💕" },
];

function localNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: DROP_TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { weekday: parts.weekday, hour: Number(parts.hour), date: `${parts.year}-${parts.month}-${parts.day}`, day: Number(parts.day) };
}
const isFirstWeekdayOfMonth = (n) => (n.day === 1 && !['Sat', 'Sun'].includes(n.weekday)) || ((n.day === 2 || n.day === 3) && n.weekday === 'Mon');

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Turns free-text deadlines like "Friday, Oct 24" or "10/24" into an end-of-day timestamp (best effort)
function parseDeadline(text) {
  const s = String(text || '').toLowerCase();
  let m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})/);
  let month; let day;
  if (m) { month = MONTHS.indexOf(m[1]); day = Number(m[2]); } else {
    m = s.match(/\b(\d{1,2})\/(\d{1,2})\b/);
    if (!m) return null;
    month = Number(m[1]) - 1; day = Number(m[2]);
  }
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const now = new Date();
  let year = now.getUTCFullYear();
  let end = new Date(Date.UTC(year, month, day + 1, 4, 0)); // ~midnight Eastern
  if (end.getTime() < now.getTime() - 60 * 86400000) end = new Date(Date.UTC(year + 1, month, day + 1, 4, 0));
  return end;
}

const YAP_CHANNEL_ID = '1560442127719338057'; // #yap (was #girl-talk)

// Tries the env ID, then the known ID, then a name match, so a renamed channel or stale env var doesn't break drops
function findChannel(guild, envKey, namePart, fallbackId) {
  const byId = (id) => (id ? guild.channels.cache.get(id) || null : null);
  return byId(env[envKey]) || byId(fallbackId)
    || guild.channels.cache.find((c) => c.type === ChannelType.GuildText && c.name.toLowerCase().includes(namePart)) || null;
}

const dropFooter = { text: 'Miss Glow • Skinfluence' };

// Each builder returns { payload, ref, answer? } or null when there's nothing real to say
const DROP_BUILDERS = {
  async closing(guild) {
    const { data: deals } = await supabase.from('brand_deals').select('*').eq('status', 'open').not('deadline', 'is', null);
    const now = Date.now();
    for (const d of deals || []) {
      const end = parseDeadline(d.deadline);
      if (!end || end.getTime() <= now || end.getTime() - now > 48 * 3600 * 1000) continue;
      const { data: done } = await supabase.from('drops').select('id').eq('kind', 'closing').eq('ref', d.id).limit(1);
      if (done?.length) continue;
      const { count } = await supabase.from('deal_applications').select('id', { count: 'exact', head: true }).eq('deal_id', d.id);
      const link = d.message_id ? `https://discord.com/channels/${guild.id}/${d.post_channel_id}/${d.message_id}` : null;
      const embed = new EmbedBuilder().setColor(config.colors.mocha)
        .setDescription([
          `⏰ **${d.title}** closes **${d.deadline}**${count ? ` and **${count}** of you already applied` : ''}.`,
          '',
          `One tap to apply in <#${d.post_channel_id}>. Worth a look if it fits you.`,
        ].join('\n'))
        .setFooter(dropFooter);
      const components = link ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('See the deal').setEmoji('💌').setStyle(ButtonStyle.Link).setURL(link),
      )] : [];
      return { payload: { embeds: [embed], components }, ref: d.id };
    }
    return null;
  },

  async shoutout() {
    const { data: deals } = await supabase.from('brand_deals').select('id,title,status').eq('status', 'closed').order('created_at', { ascending: false }).limit(10);
    for (const d of deals || []) {
      const { data: done } = await supabase.from('drops').select('id').eq('kind', 'shoutout').eq('ref', d.id).limit(1);
      if (done?.length) continue;
      const { count } = await supabase.from('deal_applications').select('id', { count: 'exact', head: true }).eq('deal_id', d.id).eq('status', 'approved');
      if (!count) continue;
      const embed = new EmbedBuilder().setColor(config.colors.mauve)
        .setDescription([
          `👑 **${count} Skinfluence ${count === 1 ? 'creator' : 'creators'}** just got approved for **${d.title}**.`,
          '',
          'Congrats to everyone selected. More deals are coming soon ✨',
        ].join('\n'))
        .setFooter(dropFooter);
      return { payload: { embeds: [embed] }, ref: d.id };
    }
    return null;
  },

  async finish(guild, used) {
    const fresh = FINISH_PROMPTS.filter((p) => !used.has(`finish:${p}`));
    const prompt = (fresh.length ? fresh : FINISH_PROMPTS)[Math.floor(Math.random() * (fresh.length || FINISH_PROMPTS.length))];
    return {
      payload: { content: `Finish this sentence 💭\n\n**"${prompt}"**\n\nBrands read this channel too 👀` },
      ref: prompt,
    };
  },

  async confession(guild, used) {
    const fresh = CONFESSIONS.filter((c) => !used.has(`confession:${c}`));
    const pick = (fresh.length ? fresh : CONFESSIONS)[Math.floor(Math.random() * (fresh.length || CONFESSIONS.length))];
    return { payload: { content: pick }, ref: pick };
  },

  async truefalse(guild, used) {
    const fresh = TRUE_FALSE.filter((t) => !used.has(`truefalse:${t.key}`));
    const pick = (fresh.length ? fresh : TRUE_FALSE)[Math.floor(Math.random() * (fresh.length || TRUE_FALSE.length))];
    return {
      payload: { content: `🤔 **True or false?**\n\n${pick.q}\n\nAnswer below before you peek at the replies 👇 I'll drop the answer in 2 hours.` },
      ref: pick.key,
      answer: pick.a,
    };
  },

  async receipts(guild) {
    const money = findChannel(guild, 'MONEY_MOVES_CHANNEL_ID', 'money-moves');
    if (!money) return null;
    return {
      payload: { content: `🧾 **Receipts Friday.**\n\nDrop your best commission screenshot from this week in <#${money.id}>. Every win counts, big or small 💸\n\nI'll react to every single one.` },
      ref: localNow().date,
    };
  },

  async glowreport() {
    const { data: creators } = await supabase.from('creators').select('gmv_30d_fastmoss').not('gmv_30d_fastmoss', 'is', null);
    const checked = (creators || []).filter((c) => Number(c.gmv_30d_fastmoss) > 0);
    if (checked.length < 5) return null; // not enough real data to brag about yet
    const total = checked.reduce((s, c) => s + Number(c.gmv_30d_fastmoss), 0);
    const itGirls = checked.filter((c) => Number(c.gmv_30d_fastmoss) >= 5000).length;
    const embed = new EmbedBuilder().setColor(config.colors.mauve)
      .setTitle('✨ Monthly glow report')
      .setDescription([
        `Skinfluence creators I've checked did **${usd(total)}** in GMV over their last 28 days, combined.`,
        itGirls ? `**${itGirls}** of you are It Girl or above 💅` : null,
        '',
        'Pretty ambitious looks good on all of you 👑',
        '',
        'Want your own numbers? Run `/gmv-stats` 💌',
      ].filter((x) => x !== null).join('\n'))
      .setFooter(dropFooter);
    return { payload: { embeds: [embed] }, ref: localNow().date.slice(0, 7) };
  },
};

async function postDrop(guild, kind, { force = false } = {}) {
  const channel = findChannel(guild, 'GIRL_TALK_CHANNEL_ID', 'yap', YAP_CHANNEL_ID);
  if (!channel) return { ok: false, reason: "I can't find #yap" };
  const { data: recent } = await supabase.from('drops').select('kind, ref').gte('posted_at', new Date(Date.now() - 30 * 86400000).toISOString());
  const used = new Set((recent || []).map((r) => `${r.kind}:${r.ref}`));
  const built = await DROP_BUILDERS[kind](guild, used);
  if (!built) return { ok: false, reason: 'nothing real to post for that one right now' };
  const msg = await channel.send({ ...built.payload, allowedMentions: { parse: [] } });
  await supabase.from('drops').insert({
    kind, ref: built.ref, channel_id: channel.id, message_id: msg.id,
    answer_text: built.answer || null,
    answer_due_at: built.answer ? new Date(Date.now() + 2 * 3600 * 1000).toISOString() : null,
  });
  console.log(`[drops] posted ${kind}${force ? ' (manual)' : ''}`);
  return { ok: true, url: msg.url };
}

// True/false answers, 2 hours later, as a reply to the original post
async function postDueAnswers(guild) {
  const { data: due } = await supabase.from('drops').select('*').eq('answered', false).not('answer_due_at', 'is', null).lte('answer_due_at', new Date().toISOString());
  for (const d of due || []) {
    const channel = guild.channels.cache.get(d.channel_id);
    const original = channel ? await channel.messages.fetch(d.message_id).catch(() => null) : null;
    if (original) await original.reply({ content: `Here's the answer 👇\n\n${d.answer_text}`, allowedMentions: { parse: [] } }).catch(() => {});
    await supabase.from('drops').update({ answered: true }).eq('id', d.id);
  }
}

let dropsRunning = false;
async function runDrops(guild) {
  if (!supabase || dropsRunning) return;
  dropsRunning = true;
  try {
    await postDueAnswers(guild);
    const now = localNow();
    if (['Sat', 'Sun'].includes(now.weekday) || now.hour < DROP_START_HOUR || now.hour >= DROP_END_HOUR) return;

    // Max one drop per day
    const { data: last } = await supabase.from('drops').select('kind, posted_at').order('posted_at', { ascending: false }).limit(1);
    if (last?.[0] && new Intl.DateTimeFormat('en-CA', { timeZone: DROP_TZ }).format(new Date(last[0].posted_at)) === now.date) return;

    // Only post if the girls have been chatting in the last 24h, and never mid-conversation
    const channel = findChannel(guild, 'GIRL_TALK_CHANNEL_ID', 'yap', YAP_CHANNEL_ID);
    if (!channel) return;
    const msgs = await channel.messages.fetch({ limit: 30 }).catch(() => null);
    const lastHuman = msgs?.find((m) => !m.author.bot);
    if (!lastHuman || Date.now() - lastHuman.createdTimestamp > 24 * 3600 * 1000) return;
    if (Date.now() - lastHuman.createdTimestamp < 15 * MIN) return;

    // Pick what to post: special days first, then real deal news, then rotate conversation starters
    const order = [];
    if (isFirstWeekdayOfMonth(now)) order.push('glowreport');
    if (now.weekday === 'Fri') order.push('receipts');
    order.push('closing', 'shoutout');
    const starters = ['finish', 'confession', 'truefalse'].filter((k) => k !== last?.[0]?.kind)
      .sort(() => Math.random() - 0.5);
    order.push(...starters);

    for (const kind of order) {
      if (kind === 'glowreport') {
        const { data: done } = await supabase.from('drops').select('id').eq('kind', 'glowreport').eq('ref', now.date.slice(0, 7)).limit(1);
        if (done?.length) continue;
      }
      const res = await postDrop(guild, kind);
      if (res.ok) break;
    }
  } catch (err) {
    console.error('[drops] run failed', err);
  } finally {
    dropsRunning = false;
  }
}

// /drop: team can fire any drop manually (skips the daily rules)
async function cmdDrop(interaction) {
  if (!requireStaff(interaction)) return;
  await interaction.deferReply({ flags: EPHEMERAL });
  const res = await postDrop(interaction.guild, interaction.options.getString('type'), { force: true });
  return interaction.editReply({ content: res.ok ? `Posted ✨ [Jump to it](${res.url})` : `Skipped: ${res.reason} 🙈` });
}

// React to every receipt dropped in #money-moves
async function reactToReceipt(message) {
  if (message.author.bot || !message.guild || !message.attachments.size) return;
  const money = findChannel(message.guild, 'MONEY_MOVES_CHANNEL_ID', 'money-moves');
  if (!money || message.channel.id !== money.id) return;
  for (const e of ['💸', '👑']) await message.react(e).catch(() => {});
}

// ---------- Invite referrals ----------
const inviteUses = new Map(); // invite code -> uses, to spot which link a new member used
let joinQueue = Promise.resolve();

async function cacheInvites(guild) {
  const invites = await guild.invites.fetch().catch((e) => {
    console.error('[invites] fetch failed (Miss Glow needs Manage Server)', e.message);
    return null;
  });
  if (!invites) return false;
  inviteUses.clear();
  invites.forEach((i) => inviteUses.set(i.code, i.uses || 0));
  return true;
}

// Joins are processed one at a time so two girls joining together don't get mixed up
function trackReferral(member) {
  joinQueue = joinQueue.then(() => detectReferral(member)).catch((e) => console.error('[invites] track failed', e));
}

async function detectReferral(member) {
  if (!supabase || member.user.bot) return;
  const before = new Map(inviteUses);
  const invites = await member.guild.invites.fetch().catch(() => null);
  if (!invites) return;
  inviteUses.clear();
  invites.forEach((i) => inviteUses.set(i.code, i.uses || 0));
  const used = invites.filter((i) => (i.uses || 0) > (before.get(i.code) || 0));
  if (used.size !== 1) return; // can't tell which link, so don't guess
  const code = used.first().code;
  const { data: owner } = await supabase.from('referral_invites').select('discord_id').eq('code', code).maybeSingle();
  if (!owner || owner.discord_id === member.id) return;
  const { error } = await supabase.from('referrals').insert({ invitee_id: member.id, inviter_id: owner.discord_id, code });
  if (error?.code === '23505') {
    // She's been here before: keep the original credit, just mark her back in
    await supabase.from('referrals').update({ left_at: null }).eq('invitee_id', member.id);
    return;
  }
  if (error) throw error;
  console.log(`[invites] ${member.user.username} joined via ${owner.discord_id}'s link`);
}

async function markReferralLeft(member) {
  if (!supabase) return;
  await supabase.from('referrals').update({ left_at: new Date().toISOString() }).eq('invitee_id', member.id).is('left_at', null);
}

// Called when she finishes verification: counts toward her bestie's total + a little DM
async function markReferralVerified(member) {
  if (!supabase) return;
  const { data } = await supabase.from('referrals').update({ verified_at: new Date().toISOString() })
    .eq('invitee_id', member.id).is('verified_at', null).select('inviter_id');
  const inviterId = data?.[0]?.inviter_id;
  if (!inviterId) return;
  const stats = await referralStats(inviterId);
  const inviter = await member.guild.members.fetch(inviterId).catch(() => null);
  if (!inviter) return;
  await inviter.send({
    embeds: [new EmbedBuilder().setColor(config.colors.mauve)
      .setTitle('Someone you invited just got verified 💖')
      .setDescription([
        `**${member.displayName}** joined Skinfluence through your link and she's officially in.`,
        '',
        `That's **${stats.verified}** ${stats.verified === 1 ? 'creator' : 'creators'} you've brought into Skinfluence 👑`,
        stats.rank ? `You're **#${stats.rank}** on the leaderboard right now. Check it with \`/inviteleaderboard\`` : null,
      ].filter((x) => x !== null).join('\n'))
      .setFooter({ text: 'Skinfluence • Big goals look good on you.' })],
  }).catch(() => {});
}

async function referralBoard(sinceIso) {
  let q = supabase.from('referrals').select('inviter_id, verified_at').not('verified_at', 'is', null).is('left_at', null);
  if (sinceIso) q = q.gte('verified_at', sinceIso);
  const { data } = await q;
  const counts = new Map();
  for (const r of data || []) counts.set(r.inviter_id, (counts.get(r.inviter_id) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

async function referralStats(userId) {
  const { data } = await supabase.from('referrals').select('verified_at, left_at').eq('inviter_id', userId);
  const rows = data || [];
  const board = await referralBoard();
  const idx = board.findIndex(([id]) => id === userId);
  return {
    joined: rows.length,
    verified: rows.filter((r) => r.verified_at && !r.left_at).length,
    pending: rows.filter((r) => !r.verified_at && !r.left_at).length,
    left: rows.filter((r) => r.left_at).length,
    rank: idx >= 0 ? idx + 1 : null,
  };
}

async function getOrCreateInvite(guild, member) {
  const { data: row } = await supabase.from('referral_invites').select('*').eq('discord_id', member.id).maybeSingle();
  if (row) {
    const alive = await guild.client.fetchInvite(row.code).catch(() => null);
    if (alive) return `https://discord.gg/${row.code}`;
  }
  const channel = guild.channels.cache.get(config.startHereChannelId);
  if (!channel) throw new Error('start-here channel not found');
  const invite = await channel.createInvite({ maxAge: 0, maxUses: 0, unique: true, reason: `Referral link for ${member.user.username}` });
  inviteUses.set(invite.code, invite.uses || 0);
  await supabase.from('referral_invites').upsert({ discord_id: member.id, code: invite.code, channel_id: channel.id }, { onConflict: 'discord_id' });
  return invite.url;
}

function statsFields(s) {
  return [
    { name: '👑 Verified', value: String(s.verified), inline: true },
    { name: '⏳ Still verifying', value: String(s.pending), inline: true },
    { name: '🏆 Rank', value: s.rank ? `#${s.rank}` : '—', inline: true },
  ];
}

// /invite link | stats
async function cmdInvite(interaction) {
  if (!supabase) return interaction.reply({ content: OOPS, flags: EPHEMERAL });
  const staff = isStaffMember(interaction.member);
  if (!staff && !interaction.member.roles.cache.has(config.verifiedRoleId)) {
    return interaction.reply({ content: 'Verify in #start-here first, then you can invite friends.', flags: EPHEMERAL });
  }
  const sub = interaction.options.getSubcommand();
  await interaction.deferReply({ flags: EPHEMERAL });

  if (sub === 'link') {
    let url;
    try {
      url = await getOrCreateInvite(interaction.guild, interaction.member);
    } catch (err) {
      console.error('[invites] create failed', err);
      return interaction.editReply({ content: "I couldn't make your link right now 🙈 Our team has been notified, try again in a bit." });
    }
    const stats = await referralStats(interaction.user.id);
    const embed = new EmbedBuilder().setColor(config.colors.mauve)
      .setTitle('Your invite link 💌')
      .setDescription([
        "Share this with creators you'd want in the community:",
        '',
        url,
        '',
        "It's yours forever and never expires. Everyone who joins through it and gets verified counts toward your spot on `/inviteleaderboard` 👑",
      ].join('\n'))
      .addFields(...statsFields(stats))
      .setFooter({ text: 'Skinfluence • Pretty ambitious.' });
    return interaction.editReply({ embeds: [embed] });
  }

  // stats
  const target = interaction.options.getUser('user');
  if (target && target.id !== interaction.user.id && !staff) {
    return interaction.editReply({ content: "Checking someone else's stats is team-only." });
  }
  const who = target || interaction.user;
  const stats = await referralStats(who.id);
  const mine = who.id === interaction.user.id;
  const line = stats.verified
    ? (mine ? `You've brought **${stats.verified}** ${stats.verified === 1 ? 'creator' : 'creators'} into Skinfluence. Thanks for growing the community 💖` : `<@${who.id}> has brought in **${stats.verified}** verified ${stats.verified === 1 ? 'creator' : 'creators'}.`)
    : (mine ? "No verified invites yet. Grab your link with `/invite link` and share it 💌" : `<@${who.id}> hasn't brought anyone in yet.`);
  const embed = new EmbedBuilder().setColor(config.colors.mauve)
    .setTitle(mine ? 'Your invite stats 💌' : `${target.username}'s invite stats 💌`)
    .setDescription(line)
    .addFields(...statsFields(stats), { name: '👯 Joined through the link', value: String(stats.joined), inline: true }, { name: '👋 Left the server', value: String(stats.left), inline: true })
    .setFooter({ text: 'Only verified members who are still here count toward the leaderboard' });
  return interaction.editReply({ embeds: [embed] });
}

// /inviteleaderboard
async function cmdInviteLeaderboard(interaction) {
  if (!supabase) return interaction.reply({ content: OOPS, flags: EPHEMERAL });
  const share = interaction.options.getBoolean('share') || false;
  const period = interaction.options.getString('period') || 'all';
  await interaction.deferReply(share ? {} : { flags: EPHEMERAL });
  const d = new Date();
  const since = period === 'month' ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString() : null;
  const board = await referralBoard(since);
  const label = period === 'month' ? 'this month' : 'all time';
  if (!board.length) {
    return interaction.editReply({ content: `No referrals ${period === 'month' ? 'this month' : ''} yet. Be the first: \`/invite link\` 💌` });
  }
  const medals = ['🥇', '🥈', '🥉'];
  const lines = board.slice(0, 10).map(([id, n], i) => `${medals[i] || `**${i + 1}.**`} <@${id}> · **${n}** ${n === 1 ? 'creator' : 'creators'}`);
  const myIdx = board.findIndex(([id]) => id === interaction.user.id);
  const me = myIdx >= 10
    ? `\n\nYou're **#${myIdx + 1}** with **${board[myIdx][1]}**. Keep it up 💅`
    : myIdx === -1 ? '\n\nNot on the board yet? Grab your link with `/invite link` 💌' : '';
  const embed = new EmbedBuilder().setColor(config.colors.mocha)
    .setTitle(`👑 Top inviters · ${label}`)
    .setDescription(`${lines.join('\n')}${me}`)
    .setFooter({ text: 'Counts verified members still in the server • /invite link to get yours' });
  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ---------- /purge (staff only) ----------
const purgingChannels = new Set();

function parsePurgeAmount(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'all') return Infinity;
  const n = Number(s.replace(/[^0-9]/g, ''));
  return Number.isInteger(n) && n >= 1 && n <= 10000 ? n : null;
}

// Messages under 14 days old go in fast batches of 100. Older ones Discord only lets us delete one at a time.
async function purgeMessages(channel, { limit, userId, keepPinned, onProgress }) {
  const cutoff = Date.now() - 14 * 86400000 + 60000;
  let deleted = 0;
  let before;
  while (deleted < limit) {
    const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch?.size) break;
    before = batch.last().id;
    let targets = [...batch.values()].filter((m) => (!userId || m.author.id === userId) && !(keepPinned && m.pinned));
    if (limit !== Infinity) targets = targets.slice(0, limit - deleted);
    const recent = targets.filter((m) => m.createdTimestamp > cutoff);
    const old = targets.filter((m) => m.createdTimestamp <= cutoff);
    if (recent.length) {
      const res = await channel.bulkDelete(recent, true).catch(() => null);
      deleted += res?.size || 0;
    }
    for (const m of old) {
      if (deleted >= limit) break;
      await m.delete().then(() => { deleted += 1; }).catch(() => {});
    }
    await onProgress?.(deleted);
    if (batch.size < 100) break;
  }
  return deleted;
}

async function runPurge(interaction, p) {
  const channel = interaction.guild.channels.cache.get(p.channelId);
  if (!channel) return interaction.editReply({ content: "That channel doesn't exist anymore 🙈", embeds: [], components: [] });
  if (purgingChannels.has(channel.id)) {
    return interaction.editReply({ content: `I'm already cleaning <#${channel.id}>. Give me a sec 🧹`, embeds: [], components: [] });
  }
  purgingChannels.add(channel.id);
  const label = p.limit === Infinity ? 'every message' : `${p.limit} message${p.limit === 1 ? '' : 's'}`;
  let lastUpdate = 0;
  try {
    await interaction.editReply({ content: `🧹 Cleaning <#${channel.id}>...`, embeds: [], components: [] }).catch(() => {});
    const deleted = await purgeMessages(channel, {
      limit: p.limit,
      userId: p.userId,
      keepPinned: p.keepPinned,
      onProgress: async (n) => {
        if (Date.now() - lastUpdate < 3000) return;
        lastUpdate = Date.now();
        await interaction.editReply({ content: `🧹 Cleaning <#${channel.id}>... **${n}** deleted so far` }).catch(() => {});
      },
    });
    const extras = [p.userId ? `from <@${p.userId}>` : null, p.keepPinned ? 'pinned messages kept' : null].filter(Boolean).join(' · ');
    await interaction.editReply({ content: `✨ Done. Deleted **${deleted}** message${deleted === 1 ? '' : 's'} in <#${channel.id}>${extras ? ` (${extras})` : ''}.` }).catch(() => {});
    await log(interaction.guild, {
      content: `🧹 <@${interaction.user.id}> purged **${deleted}** message${deleted === 1 ? '' : 's'} in <#${channel.id}> (asked for ${label}${extras ? `, ${extras}` : ''})`,
      allowedMentions: { parse: [] },
    });
  } finally {
    purgingChannels.delete(channel.id);
  }
}

async function cmdPurge(interaction) {
  if (!requireStaff(interaction)) return;
  const limit = parsePurgeAmount(interaction.options.getString('amount'));
  if (!limit) return interaction.reply({ content: 'Pick a number from 1 to 10,000, or **All** 🧹', flags: EPHEMERAL });
  const channel = interaction.options.getChannel('channel') || interaction.channel;
  const perms = channel.permissionsFor?.(interaction.guild.members.me);
  if (!perms?.has([P.ViewChannel, P.ReadMessageHistory, P.ManageMessages])) {
    return interaction.reply({ content: `I need **Manage Messages** and **Read Message History** in <#${channel.id}> to clean it 🙈`, flags: EPHEMERAL });
  }
  const p = {
    channelId: channel.id,
    limit,
    userId: interaction.options.getUser('from')?.id || null,
    keepPinned: interaction.options.getBoolean('keep_pinned') || false,
  };

  // Wiping a whole channel gets a confirm step, since it can't be undone
  if (limit === Infinity) {
    const key = stash(p);
    const embed = new EmbedBuilder().setColor(EMBED_COLORS.charcoal)
      .setTitle('Wipe this channel? 🧹')
      .setDescription([
        `This deletes **every message**${p.userId ? ` from <@${p.userId}>` : ''} in <#${channel.id}>${p.keepPinned ? ' (pinned messages stay)' : ', pinned ones included'}.`,
        '',
        "It can't be undone. Messages older than 14 days delete one at a time, so a big channel can take a while.",
      ].join('\n'));
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`purge:confirm:${key}`).setLabel('Yes, wipe it').setEmoji('🧹').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`purge:cancel:${key}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    return interaction.reply({ embeds: [embed], components: [row], flags: EPHEMERAL });
  }
  await interaction.deferReply({ flags: EPHEMERAL });
  return runPurge(interaction, p);
}

async function purgeButton(interaction, action, key) {
  if (!isStaffMember(interaction.member)) return interaction.reply({ content: 'This one is for the Skinfluence team only.', flags: EPHEMERAL });
  const p = pendingForms.get(key);
  if (!p) return interaction.update({ content: 'That expired. Run `/purge` again 🧹', embeds: [], components: [] });
  pendingForms.delete(key);
  if (action === 'cancel') return interaction.update({ content: 'Cancelled. Nothing was deleted 💕', embeds: [], components: [] });
  await interaction.update({ content: '🧹 Starting...', embeds: [], components: [] });
  return runPurge(interaction, p);
}

async function purgeAutocomplete(interaction) {
  const typed = String(interaction.options.getFocused() || '').trim();
  const options = ['All', '10', '25', '50', '100', '500'];
  const n = parsePurgeAmount(typed);
  const list = n && n !== Infinity && !options.includes(String(n)) ? [String(n), ...options] : options;
  return interaction.respond(list
    .filter((o) => !typed || o.toLowerCase().startsWith(typed.toLowerCase()) || o === String(n))
    .map((o) => ({ name: o === 'All' ? 'All (wipe the whole channel)' : `${o} messages`, value: o })));
}

// ---------- Sync: Discord members + Growi roster (feeds verification, campaign roles, GMV fallback) ----------
const setSync = (key, value) => supabase.from('sync_state').upsert({ key, value, updated_at: new Date().toISOString() })
  .then(({ error }) => { if (error) logError('sync-state', error, { key }); }, (e) => logError('sync-state', e, { key }));
const getSync = async (key) => (await supabase.from('sync_state').select('value, updated_at').eq('key', key).maybeSingle()).data;

// Members: full snapshot every hour, plus live joins/leaves
function memberRow(m) {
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
async function upsertRows(table, rows, onConflict) {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from(table).upsert(rows.slice(i, i + 500), { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}
async function syncMembers(guild) {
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
function memberJoined(member) {
  if (!supabase || member.guild.id !== config.guildId) return;
  supabase.from('discord_members').upsert(memberRow(member), { onConflict: 'discord_id' })
    .then(({ error }) => { if (error) logError('member-join', error); }, (e) => logError('member-join', e));
}
function memberLeft(member) {
  if (!supabase || member.guild.id !== config.guildId) return;
  supabase.from('discord_members').update({ left_at: new Date().toISOString() }).eq('discord_id', member.id)
    .then(({ error }) => { if (error) logError('member-leave', error); }, (e) => logError('member-leave', e));
}

// Growi: every call goes through one gate. Calls are spaced 2.1s apart and capped at 900 per rolling hour
// (Growi allows 1,000/hr and one call per 2s). Rate limits, server errors and timeouts back off and retry.
const GROWI_URL = 'https://api.growi.io/mcp';
const GROWI_HEADERS = () => ({ Authorization: `Bearer ${env.GROWI_API_KEY}`, 'User-Agent': 'miss-glow/1.0 (+skinfluence)' });
const growiCalls = [];
let growiLast = 0;
async function growiFetch(url, init = {}) {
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
let growiSession = null;
let growiId = 0;
async function growiPost(body) {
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
async function growiCall(name, args) {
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
async function growiEach(tool, args, listKey, save) {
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
function bandLow(band) {
  const m = String(band || '').match(/\$?\s*([\d.]+)\s*([kKmM]?)/);
  if (!m) return null;
  return Number(m[1]) * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1);
}
async function syncGrowiCreators() {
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
async function syncGrowiCampaigns() {
  const org = await growiCall('get_organization', {});
  const brands = new Map((org.brands || []).map((b) => [b.id, String(b.name).trim()]));
  const n = await growiEach('list_campaigns', {}, 'campaigns', (campaigns) => upsertRows('growi_campaigns', campaigns.map((c) => ({
    id: c.id, name: c.name, brand: brands.get(c.organization_id) || null, status: c.status, updated_at: new Date().toISOString(),
  })), 'id'));
  return `${n} campaigns`;
}

// Jobs: each runs on its own cycle and fails on its own; a failed job retries at the next 15-minute check.
// Status lands in sync_state as job_<key>.
const SYNC_JOBS = [
  { key: 'members', label: 'Discord members', hours: 1, run: (guild) => syncMembers(guild) },
  { key: 'creators', label: 'Growi creators & GMV', hours: 6, growi: true, run: syncGrowiCreators },
  { key: 'campaigns', label: 'Growi campaigns & brands', hours: 6, growi: true, run: syncGrowiCampaigns },
  { key: 'campaign_roles', label: 'Campaign roles', hours: 1, run: (guild) => syncCampaignRoles(guild) },
];
let syncRunning = false;
async function runSync(guild) {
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
function startCommunitySync(guild) {
  if (!supabase) return;
  setTimeout(() => runSync(guild).catch((e) => logError('sync', e)), 60 * 1000);
  setInterval(() => runSync(guild).catch((e) => logError('sync', e)), 15 * 60 * 1000);
  console.log('[sync] scheduled every 15 min');
}

// ---------- Weekly virals (Mondays 10am ET) ----------
// Every Monday at 10am New York time, posts the top 5 beauty videos on TikTok Shop by GMV in #weekly-virals with @here.
// Pool: US Beauty & Personal Care videos published in the last 14 days (top 50 by units sold, re-ranked by beauty GMV).
// A video is never featured twice within 30 days. History lives in public.weekly_virals.
// Test post (no @here, not saved to history): set sync_state 'virals_request' to {"status":"requested","channel_id":"..."}.
const VIRALS_CHANNEL_ID = env.VIRALS_CHANNEL_ID || '1579248994713084104';
const VIRALS_TZ = 'America/New_York';
const VIRALS_HOUR = Number(env.VIRALS_HOUR || 10);
const VIRALS_POOL_DAYS = 14;
const VIRALS_REPEAT_DAYS = 30;
const VIRALS_PAGES = 5;
const VIRALS_MAX_TRIES = 6;
const VIRALS_RANKS = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣'];
let viralsRunning = false;

const vCompact = (n) => {
  const x = Number(n) || 0;
  if (x >= 1e6) return `${Math.round(x / 1e5) / 10}M`;
  if (x >= 1e5) return `${Math.round(x / 1e3)}K`;
  if (x >= 1e3) return `${Math.round(x / 100) / 10}K`;
  return String(Math.round(x));
};
const vClip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

function viralsNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: VIRALS_TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { weekday: parts.weekday, hour: Number(parts.hour), date: `${parts.year}-${parts.month}-${parts.day}` };
}

// Short product name: drop the SEO tail after the first separator
function viralsProductName(title) {
  const t = String(title || 'Beauty product').replace(/^\[[^\]]*\]\s*/g, '').replace(/^\[[^\]]*\]\s*/g, '');
  const promo = /^(holiday haul|black friday|cyber monday|christmas|sale|limited|gift)\b/i;
  const seg = t.split(/\s[-–|]\s|,|\s\|\s/).map((x) => x.trim()).find((x) => x && !promo.test(x)) || t;
  return vClip(seg, 60);
}

// Hook = the caption without hashtags/mentions
function viralsHook(caption) {
  const t = String(caption || '').replace(/#[^\s#]+/g, '').replace(/@[^\s@]+/g, '').replace(/\s+/g, ' ').trim();
  return t ? vClip(t, 140) : null;
}

async function pickWeeklyVirals() {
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

function buildViralsEmbeds(picks, dateIso) {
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

async function postWeeklyVirals(guild, { channelId, ping, record }) {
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

async function viralsTick(guild) {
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

function startWeeklyVirals(guild) {
  if (!supabase) return;
  setTimeout(() => viralsTick(guild).catch((e) => console.error('[virals] tick failed', e.message)), 90 * 1000);
  setInterval(() => viralsTick(guild).catch((e) => console.error('[virals] tick failed', e.message)), 5 * 60 * 1000);
  console.log(`[virals] scheduled Mondays ${VIRALS_HOUR}:00 ${VIRALS_TZ} in ${VIRALS_CHANNEL_ID}`);
}

// ---------- Join alerts ----------
// /joins set picks a team channel; every new member gets called out there the moment they join (before verifying).
// The channel is saved in sync_state so it survives restarts.
async function announceJoin(member) {
  if (!supabase || member.user.bot) return;
  const channelId = (await getSync('joins_channel'))?.value?.channel_id;
  if (!channelId) return;
  const channel = await member.guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return console.error('[joins] alert channel is gone; run /joins set again');
  const created = Math.floor(member.user.createdTimestamp / 1000);
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setAuthor({ name: member.user.globalName || member.user.username, iconURL: member.displayAvatarURL({ size: 64 }) })
    .setDescription(`${member} just joined the server 🎀 Not verified yet.`)
    .addFields(
      { name: 'Username', value: `@${member.user.username}`, inline: true },
      { name: 'Account created', value: `<t:${created}:R>`, inline: true },
      { name: 'Member count', value: `${member.guild.memberCount}`, inline: true },
    )
    .setTimestamp();
  await channel.send({ content: `New member: ${member}`, embeds: [embed], allowedMentions: { users: [member.id] } })
    .catch((e) => console.error('[joins] could not post', e.message));
}
async function cmdJoins(interaction) {
  if (!interaction.memberPermissions.has(P.ManageGuild)) {
    return interaction.reply({ content: 'This one is for the Skinfluence team only.', flags: EPHEMERAL });
  }
  if (interaction.options.getSubcommand() === 'off') {
    await setSync('joins_channel', { channel_id: null, by: interaction.user.id });
    return interaction.reply({ content: 'Join alerts are off. Turn them back on anytime with `/joins set`.', flags: EPHEMERAL });
  }
  const channel = interaction.options.getChannel('channel', true);
  const perms = channel.permissionsFor(interaction.guild.members.me);
  if (!perms?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) {
    return interaction.reply({ content: `I can't post in ${channel} yet. Give Miss Glow View Channel, Send Messages and Embed Links there, then run \`/joins set\` again.`, flags: EPHEMERAL });
  }
  await setSync('joins_channel', { channel_id: channel.id, by: interaction.user.id });
  await channel.send({ content: `🎀 Join alerts are on. I'll post here the second someone new joins, before they verify. (Set up by ${interaction.user})`, allowedMentions: { parse: [] } });
  return interaction.reply({ content: `Done ✨ Join alerts will post in ${channel}.`, flags: EPHEMERAL });
}

// ---------- The First Glow (Friday group welcome session) ----------
// Optional. Nothing is gated on it. Session times come from the Discord event, so editing the event updates everything.
const GLOW_STAGE_ID = '1579619533298204843';
const GLOW_TZ = 'America/New_York';
const GLOW_MINUTES = 10; // minutes on stage that count as attended
const unixTs = (d) => Math.floor(new Date(d).getTime() / 1000);
const glowDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: GLOW_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const glowHour = (d) => Number(new Intl.DateTimeFormat('en-US', { timeZone: GLOW_TZ, hour: 'numeric', hourCycle: 'h23' }).format(d));

async function glowEvent(guild, maxAgeMs = 5 * 60 * 1000) {
  const subs = await refreshOnboardingSubs(guild, maxAgeMs);
  return subs?.event || null;
}

function glowNextStart(event) {
  const s = event?.scheduledStartAt;
  if (!s) return null;
  let t = new Date(s).getTime();
  while (t < Date.now() - 3 * HOUR) t += 7 * 24 * HOUR;
  return new Date(t);
}

function glowLine(start) {
  const when = start ? `<t:${unixTs(start)}:F>` : 'every Friday';
  return `Want the inside scoop first? Join **The First Glow**, our live group welcome session with Ashley, ${when}. No booking, no 1:1. Save your seat below and join when it starts 🎧`;
}

function glowCard(start, { intro } = {}) {
  const t = start ? unixTs(start) : null;
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle('The First Glow ✨')
    .setDescription([
      intro ? `${intro}\n` : null,
      'Our live group welcome session with Ashley. We cover brand deals, PR packages and how to win our creator challenges 💅',
      '',
      t ? `**Next one:** <t:${t}:F> (<t:${t}:R>)` : '**Every Friday** on the stage',
      '',
      "No booking, no 1:1. It's a group thing: save your seat, then join when it starts. Mics and cameras stay off, so you can just listen 🎧",
      '',
      'Totally optional. Brand deals are open to you either way 💖',
    ].filter((x) => x !== null).join('\n'))
    .setFooter({ text: 'Skinfluence • Big goals look good on you.' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('glow:seat').setLabel('Save my seat').setEmoji('💖').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('glow:skip').setLabel("I'm good, skip").setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row] };
}

function glowCalendarUrl(start) {
  const end = new Date(start.getTime() + HOUR);
  const f = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const p = new URLSearchParams({
    action: 'TEMPLATE',
    text: 'The First Glow ✨ Skinfluence welcome session',
    dates: `${f(start)}/${f(end)}`,
    details: `Live group welcome session with Ashley. Join the stage: ${channelUrl(config.guildId, GLOW_STAGE_ID)}`,
    location: 'Skinfluence Discord',
  });
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}

function glowLinks(start) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('Join the room').setEmoji('🎀').setStyle(ButtonStyle.Link).setURL(channelUrl(config.guildId, GLOW_STAGE_ID)),
    new ButtonBuilder().setLabel('Add to my calendar').setEmoji('📅').setStyle(ButtonStyle.Link).setURL(glowCalendarUrl(start)),
  );
}

function glowConfirm(start) {
  const t = unixTs(start);
  return {
    embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle('Seat saved 💖')
      .setDescription([
        `See you at **The First Glow** <t:${t}:F> (<t:${t}:R>) ✨`,
        '',
        "I'll DM you that morning with a button straight into the room. Add it to your calendar so you don't miss it 📅",
      ].join('\n'))
      .setFooter({ text: 'Skinfluence • Pretty ambitious.' })],
    components: [glowLinks(start)],
  };
}

function glowReminder(start) {
  const t = unixTs(start);
  return {
    embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle('Tonight: The First Glow 🎀')
      .setDescription([
        `Your seat is saved for <t:${t}:t> today (<t:${t}:R>) 💖`,
        '',
        "When it's time, tap **Join the room** and you're in. Mics and cameras off, just listen in and bring your questions for Ashley ✨",
      ].join('\n'))
      .setFooter({ text: 'Skinfluence • Big goals look good on you.' })],
    components: [glowLinks(start)],
  };
}

function glowThanks() {
  return {
    embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle('So glad you came 💖')
      .setDescription("Thanks for joining The First Glow. When you see a brand deal that fits you, apply, and open a ticket anytime you need us ✨")
      .setFooter({ text: 'Skinfluence • Pretty ambitious.' })],
  };
}

function onboardingNudge(member, creator, event) {
  const name = creator?.full_name?.split(' ')[0] || member.user.globalName || member.user.username;
  return glowCard(glowNextStart(event), { intro: `Hey ${name} 👑 You're verified, so brand deals are already open to you. One more perk if you want it:` });
}

// Anyone who already saved a seat, skipped, or attended never gets the onboarding nudge
async function glowKnownIds() {
  const ids = new Set();
  if (!supabase) return ids;
  const [{ data: seats }, { data: attended }] = await Promise.all([
    supabase.from('first_glow_seats').select('discord_id'),
    Promise.resolve({ data: [] }),
  ]);
  (seats || []).forEach((r) => ids.add(r.discord_id));
  (attended || []).forEach((r) => ids.add(r.discord_id));
  return ids;
}

async function glowSeat(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const guild = interaction.guild || await interaction.client.guilds.fetch(config.guildId);
  const start = glowNextStart(await glowEvent(guild).catch(() => null));
  if (!start || !supabase) {
    return interaction.editReply({ content: "I can't find the next session right now 🙈 Check **Events** at the top of the server." });
  }
  const now = new Date();
  const sameDay = glowDay(now) === glowDay(start) && glowHour(now) >= 10;
  const { error } = await supabase.from('first_glow_seats').upsert({
    discord_id: interaction.user.id,
    session_at: start.toISOString(),
    status: 'seated',
    source: interaction.inGuild() ? 'server' : 'dm',
    ...(sameDay ? { reminded_at: now.toISOString() } : {}),
  }, { onConflict: 'discord_id,session_at' });
  if (error) throw error;
  await supabase.from('first_glow_seats').delete().eq('discord_id', interaction.user.id).eq('status', 'skipped');
  const confirm = glowConfirm(start);
  await interaction.editReply(confirm);
  if (interaction.inGuild()) interaction.user.send(confirm).catch(() => {});
  console.log(`[glow] ${interaction.user.username} saved a seat for ${start.toISOString()}`);
}

async function glowSkip(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  if (supabase) {
    const guild = interaction.guild || await interaction.client.guilds.fetch(config.guildId);
    const start = glowNextStart(await glowEvent(guild).catch(() => null)) || new Date();
    await supabase.from('first_glow_seats').upsert(
      { discord_id: interaction.user.id, session_at: start.toISOString(), status: 'skipped', source: 'skip' },
      { onConflict: 'discord_id,session_at', ignoreDuplicates: true },
    );
  }
  return interaction.editReply({ content: "No problem. Brand deals are open to you either way. Change your mind? Type `/firstglow` anytime ✨" });
}

async function cmdFirstGlow(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const start = glowNextStart(await glowEvent(interaction.guild).catch(() => null));
  const card = glowCard(start);
  if (interaction.member && isStaffMember(interaction.member)) {
    await interaction.channel.send(card);
    return interaction.editReply({ content: 'Posted ✨' });
  }
  return interaction.editReply(card);
}

// Morning-of reminder (10am ET on session day). Discord "Interested" taps get a seat too.
async function glowRemind(guild, start) {
  const iso = start.toISOString();
  const subs = await refreshOnboardingSubs(guild, 10 * 60 * 1000);
  if (subs?.ids?.size) {
    const rows = [];
    for (const id of subs.ids) {
      const m = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
      if (!m || m.user.bot || isStaffMember(m)) continue;
      rows.push({ discord_id: id, session_at: iso, status: 'seated', source: 'interested' });
    }
    if (rows.length) await supabase.from('first_glow_seats').upsert(rows, { onConflict: 'discord_id,session_at', ignoreDuplicates: true });
  }
  const { data: due } = await supabase.from('first_glow_seats').select('discord_id')
    .eq('session_at', iso).eq('status', 'seated').is('reminded_at', null);
  let sent = 0;
  for (const r of due || []) {
    const user = await guild.client.users.fetch(r.discord_id).catch(() => null);
    const ok = user ? await user.send(glowReminder(start)).then(() => true).catch(() => false) : false;
    await supabase.from('first_glow_seats').update({ reminded_at: new Date().toISOString() }).eq('discord_id', r.discord_id).eq('session_at', iso);
    if (ok) sent += 1;
    await sleep(1500);
  }
  if (sent) await log(guild, { content: `🎀 First Glow reminders sent to ${sent} creator${sent === 1 ? '' : 's'}` });
}

// Attendance: counts minutes on the stage around session time. Staff (Ashley) never counted.
const glowMinutes = new Map();
async function glowTrackAttendance(guild, start) {
  if (!start) return;
  const diff = Date.now() - start.getTime();
  if (diff < -15 * 60 * 1000 || diff > 3 * HOUR) return;
  const stage = guild.channels.cache.get(GLOW_STAGE_ID) || await guild.channels.fetch(GLOW_STAGE_ID).catch(() => null);
  if (!stage?.members?.size) return;
  const iso = start.toISOString();
  for (const m of stage.members.values()) {
    if (m.user.bot || isStaffMember(m)) continue;
    const key = `${iso}:${m.id}`;
    const mins = (glowMinutes.get(key) || 0) + 1;
    glowMinutes.set(key, mins);
    if (mins !== GLOW_MINUTES) continue;
    await supabase.from('first_glow_seats').upsert({ discord_id: m.id, session_at: iso, status: 'attended' }, { onConflict: 'discord_id,session_at' });
    console.log(`[glow] ${m.user.username} attended (${GLOW_MINUTES}+ min)`);
  }
}

// 3h after a session: thank attendees, offer no-shows the next one (max 2 misses, then silent)
async function glowFollowUp(guild) {
  const now = Date.now();
  const { data: rows } = await supabase.from('first_glow_seats').select('discord_id, session_at, status')
    .in('status', ['seated', 'attended']).is('followed_up_at', null)
    .lt('session_at', new Date(now - 3 * HOUR).toISOString())
    .gt('session_at', new Date(now - 3 * 24 * HOUR).toISOString());
  if (!rows?.length) return;
  const next = glowNextStart(await glowEvent(guild).catch(() => null));
  const { data: misses } = await supabase.from('first_glow_seats').select('discord_id').eq('status', 'no_show');
  const missCount = new Map();
  (misses || []).forEach((r) => missCount.set(r.discord_id, (missCount.get(r.discord_id) || 0) + 1));
  let thanked = 0; let missed = 0;
  for (const r of rows) {
    const attended = r.status === 'attended';
    let payload = null;
    if (attended) payload = glowThanks();
    else if ((missCount.get(r.discord_id) || 0) < 2 && next && next.getTime() > now) {
      payload = glowCard(next, { intro: 'We missed you at The First Glow. Want a seat at the next one?' });
    }
    const user = payload ? await guild.client.users.fetch(r.discord_id).catch(() => null) : null;
    if (user && payload) await user.send(payload).catch(() => {});
    await supabase.from('first_glow_seats').update({ followed_up_at: new Date().toISOString(), ...(attended ? {} : { status: 'no_show' }) })
      .eq('discord_id', r.discord_id).eq('session_at', r.session_at);
    if (attended) thanked += 1; else missed += 1;
    await sleep(1500);
  }
  await log(guild, { content: `🎀 First Glow wrap: ${thanked} attended · ${missed} no-show${missed === 1 ? '' : 's'}` });
}

let glowRunning = false;
async function glowTick(guild) {
  if (!supabase || glowRunning) return;
  glowRunning = true;
  try {
    const start = glowNextStart(await glowEvent(guild, 60 * 1000));
    const now = new Date();
    if (start && start > now && glowDay(now) === glowDay(start) && glowHour(now) >= 10) await glowRemind(guild, start);
    await glowTrackAttendance(guild, start);
    await glowFollowUp(guild);
  } catch (err) {
    console.error('[glow] tick failed', err.message);
  } finally {
    glowRunning = false;
  }
}

// Creators asking to "book" or "schedule" onboarding in a ticket get the seat card instantly (once per ticket)
const glowRepliedTickets = new Set();
const GLOW_ASK = /onboard|welcome call|first glow|(book|schedul|set ?up|join)\w*\s+(a|my|the|an|our)?\s*(call|session)/i;
async function glowTicketAutoReply(message) {
  if (!supabase || !message.guild || message.author.bot || !GLOW_ASK.test(message.content || '')) return;
  if (glowRepliedTickets.has(message.channel.id)) return;
  if (message.member && isStaffMember(message.member)) return;
  const { data: ticket } = await supabase.from('tickets').select('id').eq('channel_id', message.channel.id).eq('status', 'open').maybeSingle();
  if (!ticket) return;
  glowRepliedTickets.add(message.channel.id);
  const start = glowNextStart(await glowEvent(message.guild).catch(() => null));
  await message.reply({ ...glowCard(start, { intro: "No booking needed. Here's how it works 👇" }), allowedMentions: { repliedUser: false } });
}

// ---------- Client ----------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel],
});

const addPanelSettings = (sc, isCreate) => sc
  .addChannelOption((o) => o.setName('channel').setDescription('Where the panel (with the button) is posted').setRequired(isCreate)
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
  .addChannelOption((o) => o.setName('category').setDescription('Category where new tickets open').setRequired(isCreate)
    .addChannelTypes(ChannelType.GuildCategory))
  .addRoleOption((o) => o.setName('support_role').setDescription('Team role that sees and handles these tickets').setRequired(isCreate))
  .addStringOption((o) => o.setName('attach_to').setDescription('Add this as another button on an existing panel (paste its message link)').setRequired(false))
  .addRoleOption((o) => o.setName('extra_role').setDescription('A second role that can also see these tickets').setRequired(false))
  .addChannelOption((o) => o.setName('log_channel').setDescription('Where open/close logs + transcripts go (default: Miss Glow log)').setRequired(false)
    .addChannelTypes(ChannelType.GuildText))
  .addStringOption((o) => o.setName('button_style').setDescription('Button color').setRequired(false)
    .addChoices({ name: 'Blurple', value: 'primary' }, { name: 'Grey', value: 'secondary' }, { name: 'Green', value: 'success' }, { name: 'Red', value: 'danger' }))
  .addStringOption((o) => o.setName('button_emoji').setDescription('Emoji on the button, e.g. 💌').setRequired(false).setMaxLength(60))
  .addStringOption((o) => o.setName('color').setDescription('Embed color').setRequired(false)
    .addChoices({ name: 'Mauve', value: 'mauve' }, { name: 'Mocha', value: 'mocha' }, { name: 'Rose Blush', value: 'blush' },
      { name: 'Nude Beige', value: 'nude' }, { name: 'Charcoal', value: 'charcoal' }))
  .addStringOption((o) => o.setName('color_hex').setDescription('Or any custom color, e.g. #D4A5B4').setRequired(false).setMaxLength(7))
  .addStringOption((o) => o.setName('name_prefix').setDescription('Ticket channel name prefix, e.g. payments → payments-001-jess').setRequired(false).setMaxLength(20))
  .addIntegerOption((o) => o.setName('max_open').setDescription('How many of these one person can have open at once (default 1)').setRequired(false).setMinValue(1).setMaxValue(10))
  .addBooleanOption((o) => o.setName('ping_support').setDescription('Ping the support role when a ticket opens (default yes)').setRequired(false));

const commands = [
  new SlashCommandBuilder()
    .setName('setup-start-here')
    .setDescription('Post the Miss Glow verification panel in this channel')
    .setDefaultMemberPermissions(P.Administrator),
  new SlashCommandBuilder()
    .setName('gmv-stats')
    .setDescription('Your TikTok Shop glow report: GMV, sales, views and audience 💅')
    .addStringOption((o) => o.setName('account').setDescription('Which of your accounts (default: your main)').setRequired(false).setAutocomplete(true))
    .addStringOption((o) => o.setName('handle').setDescription('Team only: check another creator').setRequired(false))
    .addBooleanOption((o) => o.setName('share').setDescription('Post it in the channel so everyone sees (default: just you)').setRequired(false)),
  new SlashCommandBuilder()
    .setName('accounts')
    .setDescription('Manage your connected TikTok accounts 💅')
    .addSubcommand((sc) => sc.setName('list').setDescription('See your connected accounts'))
    .addSubcommand((sc) => sc.setName('add').setDescription('Connect another TikTok account (or a few, comma separated)')
      .addStringOption((o) => o.setName('handle').setDescription('e.g. @jessbackup').setRequired(true).setMaxLength(400)))
    .addSubcommand((sc) => sc.setName('remove').setDescription('Remove an account (banned, retired, etc.)')
      .addStringOption((o) => o.setName('handle').setDescription('Which account').setRequired(true).setAutocomplete(true)))
    .addSubcommand((sc) => sc.setName('main').setDescription('Choose your main account')
      .addStringOption((o) => o.setName('handle').setDescription('Which account').setRequired(true).setAutocomplete(true)))
    .addSubcommand((sc) => sc.setName('link').setDescription("Team: connect a creator's TikTok and verify her")
      .addUserOption((o) => o.setName('member').setDescription('Which creator').setRequired(true))
      .addStringOption((o) => o.setName('handle').setDescription('Her TikTok handle(s), e.g. @kaybee8010').setRequired(true).setMaxLength(400))),
  new SlashCommandBuilder()
    .setName('topvideos')
    .setDescription("A brand's top-selling TikTok Shop videos 🎀")
    .addStringOption((o) => o.setName('brand').setDescription('Brand name, e.g. medicube').setRequired(true))
    .addIntegerOption((o) => o.setName('days').setDescription('How far back').setRequired(false)
      .addChoices({ name: 'Last 7 days', value: 7 }, { name: 'Last 28 days', value: 28 }))
    .addBooleanOption((o) => o.setName('share').setDescription('Post it in the channel so everyone sees').setRequired(false)),
  new SlashCommandBuilder()
    .setName('topbrands')
    .setDescription('Top-selling brands on TikTok Shop right now 👑')
    .addStringOption((o) => o.setName('period').setDescription('Ranking period').setRequired(false)
      .addChoices({ name: 'Last week', value: 'week' }, { name: 'Last month', value: 'month' }))
    .addStringOption((o) => o.setName('category').setDescription('Category').setRequired(false)
      .addChoices({ name: 'Beauty & Personal Care', value: 'beauty' }, { name: 'All categories', value: 'all' }))
    .addBooleanOption((o) => o.setName('share').setDescription('Post it in the channel so everyone sees').setRequired(false)),
  new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Team: post a custom Miss Glow embed (rules, announcements...) 🎀')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addChannelOption((o) => o.setName('channel').setDescription('Where to post it').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption((o) => o.setName('color').setDescription('Embed color').setRequired(false)
      .addChoices({ name: 'Mauve', value: 'mauve' }, { name: 'Mocha', value: 'mocha' }, { name: 'Rose Blush', value: 'blush' },
        { name: 'Nude Beige', value: 'nude' }, { name: 'Charcoal', value: 'charcoal' }))
    .addStringOption((o) => o.setName('ping').setDescription('Ping anyone?').setRequired(false)
      .addChoices({ name: 'No ping', value: 'none' }, { name: '@everyone', value: 'everyone' }, { name: '@here', value: 'here' }))
    .addStringOption((o) => o.setName('title').setDescription('Embed title (big bold text at the top)').setRequired(false).setMaxLength(256))
    .addStringOption((o) => o.setName('text').setDescription('Embed text. Type \\n for a new line. Leave empty to open the full editor').setRequired(false).setMaxLength(4000))
    .addStringOption((o) => o.setName('footer').setDescription('Small text at the bottom').setRequired(false).setMaxLength(2048))
    .addStringOption((o) => o.setName('button').setDescription('Link button, written as: Label | https://link').setRequired(false).setMaxLength(500))
    .addAttachmentOption((o) => o.setName('image').setDescription('Optional banner image').setRequired(false)),
  new SlashCommandBuilder()
    .setName('embed-edit')
    .setDescription('Team: edit an embed Miss Glow posted ✏️')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addStringOption((o) => o.setName('message_link').setDescription('Right-click the message → Copy Message Link').setRequired(true)),
  new SlashCommandBuilder()
    .setName('brand-deal')
    .setDescription('Team: announce a brand deal with an Apply button 💌')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addChannelOption((o) => o.setName('post_channel').setDescription('Where to announce the deal').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addChannelOption((o) => o.setName('submissions_channel').setDescription('Where applications should land (keep it private)').setRequired(true)
      .addChannelTypes(ChannelType.GuildText))
    .addStringOption((o) => o.setName('ping').setDescription('Who to ping (default @everyone)').setRequired(false)
      .addChoices({ name: '@everyone', value: 'everyone' }, { name: '@here', value: 'here' }, { name: 'No ping', value: 'none' }))
    .addAttachmentOption((o) => o.setName('image').setDescription('Optional product or brand image').setRequired(false))
    .addStringOption((o) => o.setName('campaign_link').setDescription('Campaign registration link sent on approval').setRequired(false).setMaxLength(500))
    .addStringOption((o) => o.setName('trybe_link').setDescription('Trybe registration link sent on approval').setRequired(false).setMaxLength(500))
    .addStringOption((o) => o.setName('whatsapp_link').setDescription('WhatsApp group chat link sent on approval').setRequired(false).setMaxLength(500))
    .addRoleOption((o) => o.setName('approval_role').setDescription('Role to give creators when approved').setRequired(false))
    .addChannelOption((o) => o.setName('deal_room_category').setDescription('Open a private deal room per approved creator in this category').setRequired(false)
      .addChannelTypes(ChannelType.GuildCategory)),
  new SlashCommandBuilder()
    .setName('close-deal')
    .setDescription('Team: close applications on a brand deal 🔒')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addStringOption((o) => o.setName('message_link').setDescription('Right-click the deal post → Copy Message Link').setRequired(true)),
  new SlashCommandBuilder()
    .setName('ticket-panel')
    .setDescription('Team: build and manage ticket systems 🎫')
    .setDefaultMemberPermissions(P.ManageChannels)
    .addSubcommand((sc) => addPanelSettings(sc.setName('create').setDescription('Create a ticket panel (or add a button to one)'), true))
    .addSubcommand((sc) => addPanelSettings(sc.setName('edit').setDescription('Edit a ticket panel')
      .addStringOption((o) => o.setName('panel').setDescription('Which panel').setRequired(true).setAutocomplete(true)), false))
    .addSubcommand((sc) => sc.setName('list').setDescription('See all ticket panels'))
    .addSubcommand((sc) => sc.setName('delete').setDescription('Delete a ticket panel button')
      .addStringOption((o) => o.setName('panel').setDescription('Which panel').setRequired(true).setAutocomplete(true))),
  new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Manage the ticket you are in 🎫')
    .addSubcommand((sc) => sc.setName('add').setDescription('Team: add someone to this ticket')
      .addUserOption((o) => o.setName('user').setDescription('Who to add').setRequired(true)))
    .addSubcommand((sc) => sc.setName('remove').setDescription('Team: remove someone from this ticket')
      .addUserOption((o) => o.setName('user').setDescription('Who to remove').setRequired(true)))
    .addSubcommand((sc) => sc.setName('rename').setDescription('Team: rename this ticket')
      .addStringOption((o) => o.setName('name').setDescription('New channel name').setRequired(true).setMaxLength(95)))
    .addSubcommand((sc) => sc.setName('claim').setDescription('Team: claim this ticket'))
    .addSubcommand((sc) => sc.setName('close').setDescription('Close this ticket (saves a transcript)')
      .addStringOption((o) => o.setName('reason').setDescription('Why it was closed').setRequired(false).setMaxLength(500))),
  new SlashCommandBuilder()
    .setName('creator')
    .setDescription('Team: everything Miss Glow knows about a creator 💅')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addUserOption((o) => o.setName('user').setDescription('Which creator').setRequired(true)),
  new ContextMenuCommandBuilder()
    .setName('Creator card')
    .setType(ApplicationCommandType.User)
    .setDefaultMemberPermissions(P.ManageMessages),
  new SlashCommandBuilder()
    .setName('export')
    .setDescription('Team: download a CSV of creators 📤')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addStringOption((o) => o.setName('tier').setDescription('Minimum tier').setRequired(false)
      .addChoices({ name: '🎀 Glow Girl and up (everyone)', value: 'glow' }, { name: '✨ Rising Glow and up ($1K+)', value: 'rising' },
        { name: '💅 It Girl and up ($5K+)', value: 'it' }, { name: '👑 Main Character ($15K+)', value: 'main' }))
    .addIntegerOption((o) => o.setName('min_gmv').setDescription('Or a custom minimum 28-day GMV in dollars').setRequired(false).setMinValue(0))
    .addStringOption((o) => o.setName('deal').setDescription('Only creators who applied to this brand deal').setRequired(false).setAutocomplete(true))
    .addStringOption((o) => o.setName('deal_status').setDescription('Their status on that deal').setRequired(false)
      .addChoices({ name: 'Any', value: 'any' }, { name: 'Approved', value: 'approved' }, { name: 'Floater', value: 'floater' }, { name: 'Waitlisted', value: 'waitlisted' },
        { name: 'Passed', value: 'passed' }, { name: 'Pending', value: 'pending' }))
    .addStringOption((o) => o.setName('onboarding').setDescription('Onboarding call status').setRequired(false)
      .addChoices({ name: 'Any', value: 'any' }, { name: 'Tapped Interested', value: 'interested' }, { name: 'Not Interested yet', value: 'not_interested' })),
  new SlashCommandBuilder()
    .setName('drop')
    .setDescription('Team: post an engagement drop in #yap right now 💬')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addStringOption((o) => o.setName('type').setDescription('Which drop').setRequired(true)
      .addChoices({ name: '⏰ Deal closing soon', value: 'closing' }, { name: '👑 Approved shoutout', value: 'shoutout' },
        { name: '💭 Finish the sentence', value: 'finish' }, { name: '🚨 Violation confession', value: 'confession' },
        { name: '🤔 True or false', value: 'truefalse' }, { name: '🧾 Receipts Friday', value: 'receipts' },
        { name: '✨ Monthly glow report', value: 'glowreport' })),
  new SlashCommandBuilder()
    .setName('invite')
    .setDescription('Your personal Skinfluence invite link + stats 💌')
    .addSubcommand((sc) => sc.setName('link').setDescription('Get your personal invite link (never expires)'))
    .addSubcommand((sc) => sc.setName('stats').setDescription("See how many creators you've brought in")
      .addUserOption((o) => o.setName('user').setDescription('Team only: check someone else').setRequired(false))),
  new SlashCommandBuilder()
    .setName('inviteleaderboard')
    .setDescription('Top inviters bringing creators into Skinfluence 👑')
    .addStringOption((o) => o.setName('period').setDescription('Time frame').setRequired(false)
      .addChoices({ name: 'All time', value: 'all' }, { name: 'This month', value: 'month' }))
    .addBooleanOption((o) => o.setName('share').setDescription('Post it in the channel so everyone sees').setRequired(false)),
  new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Team: delete recent messages in a channel 🧹')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addStringOption((o) => o.setName('amount').setDescription('How many recent messages, or All').setRequired(true).setAutocomplete(true))
    .addChannelOption((o) => o.setName('channel').setDescription('Which channel (default: this one)').setRequired(false)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice))
    .addUserOption((o) => o.setName('from').setDescription('Only delete messages from this person').setRequired(false))
    .addBooleanOption((o) => o.setName('keep_pinned').setDescription('Leave pinned messages alone (default: delete them too)').setRequired(false)),
  new SlashCommandBuilder()
    .setName('joins')
    .setDescription('Team: post an alert in a channel whenever someone new joins 🎀')
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('set').setDescription('Pick the channel for join alerts')
      .addChannelOption((o) => o.setName('channel').setDescription('Where join alerts go').setRequired(true)
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s.setName('off').setDescription('Stop posting join alerts')),
  new SlashCommandBuilder()
    .setName('campaign')
    .setDescription('Team: campaign tools 🎀')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addSubcommandGroup((g) => g.setName('role').setDescription('Give a brand role to creators on a campaign')
      .addSubcommand((sc) => sc.setName('add').setDescription('Give a brand role to everyone on a Growi campaign and/or in a creator CSV')
        .addRoleOption((o) => o.setName('role').setDescription('The brand role to give').setRequired(true))
        .addStringOption((o) => o.setName('campaign').setDescription('Growi campaign: start typing the brand (no export needed)').setRequired(false).setAutocomplete(true))
        .addAttachmentOption((o) => o.setName('file').setDescription('Or upload a creator list .csv (e.g. a Growi export)').setRequired(false))
        .addBooleanOption((o) => o.setName('keep_synced').setDescription('Keep giving the role to new enrollees + new joiners, hourly (default yes)').setRequired(false)))
      .addSubcommand((sc) => sc.setName('list').setDescription('See which campaigns are synced to roles'))
      .addSubcommand((sc) => sc.setName('stop').setDescription('Stop syncing a campaign role (nobody loses the role)')
        .addStringOption((o) => o.setName('link').setDescription('Which sync').setRequired(true).setAutocomplete(true)))),
  new SlashCommandBuilder()
    .setName('unverified')
    .setDescription('Team: count of unverified members + a CSV of their Discord usernames')
    .setDefaultMemberPermissions(P.ManageMessages)
    .addBooleanOption((o) => o.setName('over_24h_only').setDescription('Only put members unverified 24h+ in the CSV (default: everyone unverified)').setRequired(false)),
  new SlashCommandBuilder().setName('firstglow').setDescription('The First Glow: save your seat for our live welcome session ✨'),
].map((c) => c.toJSON());

// ---------- Errors: one line each, staff alerted once per new error type (per 6h) ----------
const errorSeen = new Map();
function logError(scope, err, ctx = {}) {
  const code = err?.code ?? err?.status ?? err?.name ?? 'Error';
  const msg = String(err?.message || err || '').split('\n')[0].slice(0, 300);
  const extra = Object.entries(ctx).filter(([, v]) => v != null).map(([k, v]) => `${k}=${v}`).join(' ');
  console.error(`[${scope}] ${code}: ${msg}${extra ? ` (${extra})` : ''}`);
  const sig = `${scope}|${code}|${msg.replace(/\d{6,}/g, '#').slice(0, 120)}`;
  const last = errorSeen.get(sig) || 0;
  if (Date.now() - last < 6 * HOUR) return;
  errorSeen.set(sig, Date.now());
  let guild = null;
  try { guild = client.guilds.cache.get(config.guildId); } catch {}
  if (guild) log(guild, { content: `🚨 **${scope}** error: \`${code}\` ${msg}${extra ? `\n${extra}` : ''}\n(I'll stay quiet about this one for 6 hours.)`.slice(0, 1900) }).catch(() => {});
}

// ---------- Verification upkeep ----------
// Old per-creator verify channels: delete any older than 30 minutes (the pop-up form doesn't make new ones).
// Mismatch report: members with a creator profile but no Verified role (staff may have removed it on purpose,
// so it's reported, not changed). Tapping Verify gives the role back to anyone with a profile.
async function verifyUpkeep(guild) {
  let deleted = 0;
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const ch of guild.channels.cache.values()) {
    if (ch.type !== ChannelType.GuildText || !isVerifyChannel(ch) || !ch.name.startsWith('verify-')) continue;
    if ((ch.createdTimestamp || 0) > cutoff) continue;
    const ok = await ch.delete('Old verification channel (verification is a pop-up form now)').then(() => true).catch((e) => { logError('verify-sweep', e, { channel: ch.id }); return false; });
    if (ok) { deleted += 1; await sleep(1200); }
  }
  let noRole = 0;
  if (supabase) {
    const { data } = await supabase.from('creators').select('discord_id').not('verified_at', 'is', null);
    noRole = (data || []).filter((r) => { const m = guild.members.cache.get(r.discord_id); return m && !m.roles.cache.has(config.verifiedRoleId); }).length;
  }
  if (deleted) {
    console.log(`[verify] upkeep: ${deleted} old verify channel(s) deleted`);
    await log(guild, { content: `🧹 Deleted ${deleted} old verification channel(s). Verification is a pop-up form now, so no new ones get made.` });
  }
  if (noRole) console.log(`[verify] ${noRole} member(s) have a creator profile but no Verified role`);
}

// Refresh the #start-here panel copy if it still describes the old private-channel flow
async function refreshStartHerePanel(guild) {
  const ch = await guild.channels.fetch(config.startHereChannelId).catch(() => null);
  if (!ch) return;
  const msgs = await ch.messages.fetch({ limit: 50 }).catch(() => null);
  for (const m of msgs?.values() || []) {
    if (m.author.id !== client.user.id) continue;
    const hasVerify = m.components?.some((row) => row.components?.some((c) => c.customId === 'verify:start'));
    if (!hasVerify) continue;
    if (String(m.embeds?.[0]?.description || '').includes('private channel')) {
      await m.edit(buildStartHereMessage()).catch((e) => logError('start-here', e));
      console.log('[verify] #start-here panel updated to the pop-up flow');
    }
  }
}

// ---------- FastMoss background recheck ----------
// Works through accounts that were never checked, hit a FastMoss error, or are due a recheck.
// Order: errors first, then never-checked (newest first), then untracked. Credit-capped per day
// (FASTMOSS_RECHECK_DAILY, default 20) plus a one-time backfill allowance kept in sync_state
// 'fm_backfill' (default 300) for accounts never checked. Found accounts aren't refreshed here:
// deal applications, /gmv-stats and the creator card's Refresh button pull them live.
const FM_RECHECK_DAILY = Number(env.FASTMOSS_RECHECK_DAILY || 20);
let fmRecheckRunning = false;
async function fmRecheckTick() {
  if (!supabase || !env.FASTMOSS_API_KEY || fmRecheckRunning) return;
  fmRecheckRunning = true;
  try {
    const day = todayKey();
    const budget = (await getSync('fm_recheck_budget'))?.value;
    let used = budget?.day === day ? Number(budget.used) || 0 : 0;
    const backfillRow = (await getSync('fm_backfill'))?.value;
    let backfill = backfillRow ? Number(backfillRow.remaining) || 0 : 300;
    const nowIso = new Date().toISOString();
    const { data: due } = await supabase.from('creator_accounts')
      .select('discord_id, tiktok_handle, fm_status, added_at')
      .or(`fm_status.is.null,and(fm_status.neq.found,fm_next_check_at.lte."${nowIso}")`)
      .limit(500);
    const rank = (a) => (a.fm_status === 'error' ? 0 : a.fm_status == null ? 1 : 2);
    const queue = (due || []).sort((a, b) => rank(a) - rank(b) || String(b.added_at).localeCompare(String(a.added_at))).slice(0, 12);
    let done = 0;
    for (const a of queue) {
      const fromBackfill = a.fm_status == null && backfill > 0;
      if (!fromBackfill && used >= FM_RECHECK_DAILY) break;
      let spent = 0;
      const r = await lookupAccount(a.discord_id, a.tiktok_handle, () => { spent += 1; }, { fresh: true });
      if (fromBackfill) backfill = Math.max(0, backfill - spent); else used += spent;
      done += 1;
      if (r.status === 'error') break; // FastMoss is down: stop and try next tick
      await sleep(2000);
    }
    await setSync('fm_recheck_budget', { day, used });
    await setSync('fm_backfill', { remaining: backfill });
    if (done) console.log(`[fastmoss] recheck: ${done} account(s), ${used}/${FM_RECHECK_DAILY} daily credits, backfill left ${backfill}`);
  } catch (err) {
    console.error('[fastmoss] recheck failed', err.message);
  } finally {
    fmRecheckRunning = false;
  }
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Miss Glow is online as ${c.user.tag}`);
  try {
    await new REST({ version: '10' }).setToken(config.token)
      .put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: commands });
    console.log(`Registered ${commands.length} slash command(s).`);
  } catch (err) {
    console.error('[commands] registration failed', err);
  }
  const guild = await c.guilds.fetch(config.guildId).catch(() => null);
  if (guild) {
    guild.members.fetch().then(() => verifyUpkeep(guild)).catch((e) => logError('verify-upkeep', e));
    setInterval(() => verifyUpkeep(guild).catch((e) => logError('verify-upkeep', e)), 30 * 60 * 1000);
    refreshStartHerePanel(guild).catch((e) => logError('start-here', e));
    setTimeout(() => runNudges(guild), 2 * 60 * 1000);
    setInterval(() => runNudges(guild), HOUR);
    console.log('[nudges] scheduled hourly');
    setTimeout(() => runDrops(guild), 3 * 60 * 1000);
    setInterval(() => runDrops(guild), 20 * 60 * 1000);
    console.log('[drops] scheduled');
    startCommunitySync(guild);
    startWeeklyVirals(guild);
    setInterval(() => glowTick(guild), 60 * 1000);
    console.log('[glow] First Glow tick scheduled');
    cacheInvites(guild).then((ok) => console.log(`[invites] ${ok ? `tracking ${inviteUses.size} invites` : 'tracking OFF until Miss Glow has Manage Server'}`));
  }
  if (!env.FASTMOSS_API_KEY) {
    console.warn('[fastmoss] FASTMOSS_API_KEY not set. Data commands will fail until it is added.');
  } else {
    try {
      await loadUsage();
      fmReady = fmInit();
      const info = await fmReady;
      console.log(`[fastmoss] connected to ${info?.serverInfo?.name || 'FastMoss MCP'}`);
    } catch (err) {
      fmReady = null;
      console.error('[fastmoss] connection failed', err.message);
    }
    setTimeout(() => fmRecheckTick(), 90 * 1000);
    setInterval(() => fmRecheckTick(), 5 * 60 * 1000);
    console.log('[fastmoss] recheck scheduled every 5 min');
  }
});

client.on(Events.GuildMemberAdd, (member) => {
  if (member.guild.id === config.guildId) {
    announceJoin(member).catch((e) => console.error('[joins]', e.message));
    sendWelcomeDM(member);
    trackReferral(member);
    memberJoined(member);
  }
});

client.on(Events.GuildMemberRemove, (member) => {
  if (member.guild.id === config.guildId) markReferralLeft(member).catch(() => {});
  memberLeft(member);
});


// ---------- Campaign roles: brand channel access for creators on a campaign ----------
// /campaign role add gives a brand role to every Skinfluence member enrolled in a Growi campaign (from the synced
// Growi roster) and/or listed in an uploaded CSV. With keep_synced on, the hourly sync keeps giving the role to
// enrolled creators who join or get matched later. Roles are only ever added here, never removed.
const CR_ACTIVE = ['active', 'paused'];
const crNorm = (s) => String(s || '').trim().toLowerCase()
  .replace(/^https?:\/\/(www\.)?tiktok\.com\//, '').replace(/^@/, '').split(/[/?\s]/)[0] || null;
const crCell = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));

function crRoleProblem(guild, role) {
  if (!role || role.id === guild.id) return 'Pick a brand role (not @everyone).';
  if (role.managed) return `${role} belongs to an app, so I can't hand it out.`;
  if (config.staffRoleId && role.id === config.staffRoleId) return `${role} is the team role. I only hand out brand roles.`;
  if (role.permissions.any([P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.BanMembers, P.KickMembers])) {
    return `${role} has team-level permissions, so I won't mass-assign it. Brand roles only 💅`;
  }
  if (!role.editable) return `${role} sits above my role. Drag Miss Glow's role above it in Server Settings → Roles, then run it again.`;
  return null;
}

// Every current member and the ways we can recognise her: Growi user id, TikTok handles, Discord username
async function crMemberIndex(guild) {
  const [{ data: mm, error }, members] = await Promise.all([supabase.rpc('member_match'), guild.members.fetch()]);
  if (error) throw new Error(error.message);
  const byHandle = new Map();
  const byUser = new Map();
  const byDiscord = new Map();
  for (const m of members.values()) if (!m.user.bot) byDiscord.set(m.user.username.toLowerCase(), m.id);
  for (const r of mm || []) {
    if (!members.has(r.discord_id)) continue;
    if (r.user_id) byUser.set(String(r.user_id), r.discord_id);
    for (const h of r.handles || []) if (h) byHandle.set(String(h).toLowerCase(), r.discord_id);
  }
  return { members, byHandle, byUser, byDiscord };
}
const crMatchCreator = (c, idx) =>
  idx.byUser.get(String(c.user_id)) || (c.tiktok_handle && idx.byHandle.get(c.tiktok_handle)) || (c.discord_handle && idx.byDiscord.get(c.discord_handle)) || null;

// Creators currently enrolled in a campaign, from the Growi roster Miss Glow syncs every 3 hours
async function crCampaignCreators(campaignId) {
  const id = Number(campaignId);
  const { data, error } = await supabase.from('growi_creators')
    .select('user_id, name, email, tiktok_handle, discord_handle, campaigns').contains('campaigns', JSON.stringify([{ campaign_id: id }]));
  if (error) throw new Error(error.message);
  return (data || []).filter((c) => (c.campaigns || []).some((x) => Number(x.campaign_id) === id && CR_ACTIVE.includes(x.enrollment_status)));
}

function crParseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const delim = [',', '\t', ';'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

// Pull TikTok handle / email / Discord username / name out of each CSV row. Works with Growi exports and
// hand-made lists: headers are matched loosely, and a list with no headers is read cell by cell.
function crCsvPeople(rows) {
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (test) => head.findIndex(test);
  const iEmail = col((h) => h.includes('email'));
  const iDiscord = col((h) => h.includes('discord'));
  const iTiktok = col((h) => h.includes('tiktok') && !h.includes('shop name') && !h.includes('id'));
  const iHandle = iTiktok >= 0 ? iTiktok : col((h) => (h.includes('handle') || h.includes('username')) && !h.includes('discord') && !h.includes('instagram'));
  const iName = col((h) => h.includes('name') && !h.includes('user') && !h.includes('campaign') && !h.includes('shop'));
  if (iEmail < 0 && iDiscord < 0 && iHandle < 0) {
    return rows.flatMap((r) => r.map((c) => c.trim()).filter(Boolean).map((c) => (c.includes('@') && c.includes('.') && !c.includes('tiktok.com')
      ? { email: c.toLowerCase(), label: c } : { tiktok: crNorm(c), discord: crNorm(c), label: c })));
  }
  return rows.slice(1).map((r) => {
    const get = (i) => (i >= 0 ? String(r[i] || '').trim() : '');
    const p = { tiktok: crNorm(get(iHandle)), email: get(iEmail).toLowerCase() || null, discord: crNorm(get(iDiscord)), name: get(iName) || null };
    p.label = p.tiktok ? `@${p.tiktok}` : p.email || p.discord || p.name || r.join(' ').slice(0, 60);
    return p;
  }).filter((p) => p.tiktok || p.email || p.discord);
}

async function crMatchCsv(people, idx) {
  const emails = [...new Set(people.map((p) => p.email).filter(Boolean))];
  const byEmail = new Map();
  for (let i = 0; i < emails.length; i += 200) {
    const { data, error } = await supabase.from('growi_creators').select('user_id, email, tiktok_handle, discord_handle').in('email', emails.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const c of data || []) byEmail.set(c.email, c);
  }
  const matched = new Set();
  const missing = [];
  for (const p of people) {
    const g = p.email && byEmail.get(p.email);
    const id = (p.tiktok && idx.byHandle.get(p.tiktok)) || (g && crMatchCreator(g, idx)) || (p.discord && idx.byDiscord.get(p.discord)) || null;
    if (id) matched.add(id); else missing.push(p);
  }
  return { matched, missing };
}

async function crApply(guild, role, ids) {
  let added = 0;
  let already = 0;
  let failed = 0;
  for (const id of ids) {
    const m = guild.members.cache.get(id);
    if (!m || m.user.bot) continue;
    if (m.roles.cache.has(role.id)) { already += 1; continue; }
    try {
      await m.roles.add(role, 'Campaign role (Miss Glow)');
      added += 1;
    } catch (err) {
      failed += 1;
      console.error('[campaign-role] add failed', id, err.message);
    }
  }
  return { added, already, failed };
}

async function cmdCampaign(interaction) {
  if (!requireStaff(interaction)) return;
  const sub = interaction.options.getSubcommand();
  if (sub === 'list') return crList(interaction);
  if (sub === 'stop') return crStop(interaction);
  return crAdd(interaction);
}

async function crAdd(interaction) {
  const o = interaction.options;
  const role = o.getRole('role', true);
  const campaignId = o.getString('campaign');
  const file = o.getAttachment('file');
  const keepSynced = o.getBoolean('keep_synced') ?? true;
  if (!campaignId && !file) {
    return interaction.reply({ content: 'Pick a `campaign` (I find the creators myself), upload a creator list `file`, or both 💕', flags: EPHEMERAL });
  }
  const problem = crRoleProblem(interaction.guild, interaction.guild.roles.cache.get(role.id) || role);
  if (problem) return interaction.reply({ content: problem, flags: EPHEMERAL });
  if (file && (file.size > 5 * 1024 * 1024 || /\.(xlsx|xls|numbers)$/i.test(file.name))) {
    return interaction.reply({ content: 'Send the list as a **.csv** under 5 MB. In Growi, export as CSV (or in Sheets: File → Download → CSV).', flags: EPHEMERAL });
  }
  await interaction.deferReply({ flags: EPHEMERAL });

  let campaign = null;
  if (campaignId) {
    const { data } = await supabase.from('growi_campaigns').select('id, name, brand').eq('id', Number(campaignId)).maybeSingle();
    campaign = data ? { ...data, name: String(data.name).trim() } : null;
    if (!campaign) return interaction.editReply("I couldn't find that campaign. Pick one from the list as you type (campaigns sync from Growi every 6 hours).");
  }
  const idx = await crMemberIndex(interaction.guild);
  const target = new Set();
  const missing = [];
  let enrolled = 0;
  let csvRows = 0;
  if (campaign) {
    const creators = await crCampaignCreators(campaign.id);
    enrolled = creators.length;
    for (const c of creators) {
      const id = crMatchCreator(c, idx);
      if (id) target.add(id);
      else missing.push({ label: c.tiktok_handle ? `@${c.tiktok_handle}` : c.email || c.name, tiktok: c.tiktok_handle, email: c.email, name: c.name });
    }
  }
  if (file) {
    const res = await fetch(file.url);
    if (!res.ok) return interaction.editReply("I couldn't open that file. Try uploading it again 🙈");
    const people = crCsvPeople(crParseCsv(await res.text()));
    csvRows = people.length;
    if (!people.length && !campaign) return interaction.editReply("I couldn't find any TikTok handles, emails or Discord usernames in that file. Make sure it has a header row like `TikTok Handle` or `Email`.");
    const r = await crMatchCsv(people, idx);
    for (const id of r.matched) target.add(id);
    const seen = new Set(missing.map((m) => m.tiktok || m.email));
    for (const p of r.missing) if (!seen.has(p.tiktok || p.email)) missing.push(p);
  }

  const done = await crApply(interaction.guild, role, target);
  let synced = false;
  if (campaign && keepSynced) {
    const { error } = await supabase.from('campaign_role_links').upsert({
      campaign_id: campaign.id, campaign_name: campaign.name, brand: campaign.brand, role_id: role.id,
      created_by: interaction.user.id, active: true, last_run_at: new Date().toISOString(), last_added: done.added,
    }, { onConflict: 'campaign_id,role_id' });
    if (error) console.error('[campaign-role] link save failed', error.message);
    else synced = true;
  }

  const lines = [
    `**${done.added}** creator${done.added === 1 ? '' : 's'} just got ${role} ✨`,
    done.already ? `${done.already} already had it` : null,
    done.failed ? `⚠️ ${done.failed} failed (check my role is above ${role})` : null,
    campaign ? `📋 ${enrolled} enrolled in **${campaign.name}** on Growi` : null,
    file ? `📄 ${csvRows} creator${csvRows === 1 ? '' : 's'} read from ${file.name}` : null,
    missing.length ? `🔎 ${missing.length} not found in Skinfluence. They're in the attached CSV, so you can invite them or check their handle.` : null,
    synced ? `🔁 Synced: anyone else who enrolls in this campaign or joins Skinfluence later gets ${role} automatically (checked hourly). Stop with \`/campaign role stop\`.` : null,
  ].filter(Boolean);
  const embed = new EmbedBuilder().setColor(config.colors.mauve).setTitle('Campaign role sent 🎀').setDescription(lines.join('\n'));
  const files = [];
  if (missing.length) {
    const csv = ['tiktok_handle,email,name', ...missing.map((m) => [m.tiktok || '', m.email || '', m.name || ''].map(crCell).join(','))].join('\n');
    files.push({ attachment: Buffer.from(csv, 'utf8'), name: `not-in-skinfluence-${(campaign?.name || role.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)}.csv` });
  }
  await interaction.editReply({ embeds: [embed], files });
  await log(interaction.guild, {
    content: `🎀 ${interaction.user} gave ${role} to ${done.added} creator${done.added === 1 ? '' : 's'}${campaign ? ` on **${campaign.name}**` : ''}${file ? ` from ${file.name}` : ''}${synced ? ' (synced hourly)' : ''}`,
    allowedMentions: { parse: [] },
  });
}

async function crList(interaction) {
  const { data } = await supabase.from('campaign_role_links').select('*').eq('active', true).order('created_at', { ascending: false });
  if (!data?.length) return interaction.reply({ content: 'No campaigns are synced right now. Start one with `/campaign role add`.', flags: EPHEMERAL });
  const desc = data.slice(0, 30).map((l) => `<@&${l.role_id}> ← **${l.campaign_name}**${l.brand ? ` (${l.brand})` : ''}${l.last_run_at ? ` · checked <t:${Math.floor(Date.parse(l.last_run_at) / 1000)}:R>` : ''}`).join('\n');
  const embed = new EmbedBuilder().setColor(config.colors.mauve).setTitle('Synced campaign roles 🔁').setDescription(desc);
  return interaction.reply({ embeds: [embed], flags: EPHEMERAL, allowedMentions: { parse: [] } });
}

async function crStop(interaction) {
  const id = Number(interaction.options.getString('link', true));
  const { data } = await supabase.from('campaign_role_links').update({ active: false }).eq('id', id).select('role_id, campaign_name').maybeSingle();
  if (!data) return interaction.reply({ content: "I couldn't find that sync. Pick it from the list as you type.", flags: EPHEMERAL });
  return interaction.reply({ content: `Stopped syncing <@&${data.role_id}> for **${data.campaign_name}**. Nobody loses the role, I just stop adding new people.`, flags: EPHEMERAL, allowedMentions: { parse: [] } });
}

async function campaignAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  const q = String(focused.value || '').trim();
  if (focused.name === 'link') {
    const { data } = await supabase.from('campaign_role_links').select('id, campaign_name, role_id').eq('active', true).order('created_at', { ascending: false }).limit(25);
    const roles = interaction.guild.roles.cache;
    return interaction.respond((data || [])
      .filter((l) => !q || l.campaign_name.toLowerCase().includes(q.toLowerCase()))
      .map((l) => ({ name: `${l.campaign_name} → @${roles.get(l.role_id)?.name || 'deleted role'}`.slice(0, 100), value: String(l.id) })));
  }
  let req = supabase.from('growi_campaigns').select('id, name, brand, status').order('id', { ascending: false }).limit(25);
  if (q) req = req.or(`name.ilike.%${q.replace(/[%,()]/g, '')}%,brand.ilike.%${q.replace(/[%,()]/g, '')}%`);
  else req = req.eq('status', 'active');
  const { data } = await req;
  return interaction.respond((data || []).map((c) => ({
    name: `${c.name.trim()}${c.brand ? ` · ${c.brand}` : ''}${c.status !== 'active' ? ` (${c.status})` : ''}`.slice(0, 100), value: String(c.id),
  })));
}

// Hourly: give synced campaign roles to enrolled creators who joined or got matched since the last run
async function syncCampaignRoles(guild) {
  const { data: links, error } = await supabase.from('campaign_role_links').select('*').eq('active', true);
  if (error) throw new Error(error.message);
  if (!links?.length) return 'no synced campaigns';
  const idx = await crMemberIndex(guild);
  let total = 0;
  for (const link of links) {
    const role = guild.roles.cache.get(link.role_id);
    if (!role || crRoleProblem(guild, role)) continue;
    const ids = (await crCampaignCreators(link.campaign_id)).map((c) => crMatchCreator(c, idx)).filter(Boolean);
    const r = await crApply(guild, role, ids);
    total += r.added;
    await supabase.from('campaign_role_links').update({ last_run_at: new Date().toISOString(), last_added: r.added }).eq('id', link.id);
    if (r.added) await log(guild, { content: `🔁 Campaign sync: ${r.added} more creator${r.added === 1 ? '' : 's'} got ${role} for **${link.campaign_name}**`, allowedMentions: { parse: [] } });
  }
  return `${total} role${total === 1 ? '' : 's'} added across ${links.length} synced campaign${links.length === 1 ? '' : 's'}`;
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName === 'purge') return purgeAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    if (interaction.commandName === 'export') return dealAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    if (interaction.commandName === 'campaign') return campaignAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    if (interaction.commandName === 'ticket-panel') return panelAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    return handleAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
  }
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'setup-start-here') {
      if (!interaction.memberPermissions.has(P.Administrator)) {
        return interaction.reply({ content: 'Admins only.', flags: EPHEMERAL });
      }
      await interaction.channel.send(buildStartHereMessage());
      return interaction.reply({ content: 'Start-here panel posted ✨', flags: EPHEMERAL });
    }
    if (interaction.isUserContextMenuCommand() && interaction.commandName === 'Creator card') {
      return await cmdCreator(interaction, interaction.targetUser.id);
    }
    if (interaction.isButton() && interaction.customId.startsWith('purge:')) {
      const [, action, key] = interaction.customId.split(':');
      return await purgeButton(interaction, action, key);
    }
    if (interaction.isButton() && interaction.customId.startsWith('crt:refresh:')) {
      return await refreshCreatorCard(interaction, interaction.customId.split(':')[2]);
    }
    if (interaction.isButton() && interaction.customId.startsWith('glow:')) {
      const action = interaction.customId.split(':')[1];
      if (action === 'seat') return await glowSeat(interaction);
      if (action === 'skip') return await glowSkip(interaction);
    }
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'firstglow') return await cmdFirstGlow(interaction);
      if (interaction.commandName === 'campaign') return await cmdCampaign(interaction);
      if (interaction.commandName === 'creator') return await cmdCreator(interaction, interaction.options.getUser('user').id);
      if (interaction.commandName === 'export') return await cmdExport(interaction);
      if (interaction.commandName === 'drop') return await cmdDrop(interaction);
      if (interaction.commandName === 'invite') return await cmdInvite(interaction);
      if (interaction.commandName === 'inviteleaderboard') return await cmdInviteLeaderboard(interaction);
      if (interaction.commandName === 'purge') return await cmdPurge(interaction);
      if (interaction.commandName === 'joins') return await cmdJoins(interaction);
      if (interaction.commandName === 'unverified') return await cmdUnverified(interaction);
      if (interaction.commandName === 'gmv-stats') return await runDataCommand(interaction, cmdGmvStats);
      if (interaction.commandName === 'topvideos') return await runDataCommand(interaction, cmdTopVideos);
      if (interaction.commandName === 'topbrands') return await runDataCommand(interaction, cmdTopBrands);
      if (interaction.commandName === 'accounts') return await cmdAccounts(interaction);
      if (interaction.commandName === 'ticket-panel') return await cmdTicketPanel(interaction);
      if (interaction.commandName === 'ticket') return await cmdTicket(interaction);
      if (interaction.commandName === 'embed') return await cmdEmbed(interaction);
      if (interaction.commandName === 'embed-edit') return await cmdEmbedEdit(interaction);
      if (interaction.commandName === 'brand-deal') return await cmdBrandDeal(interaction);
      if (interaction.commandName === 'close-deal') return await cmdCloseDeal(interaction);
    }
    if (interaction.isButton() && interaction.customId.startsWith('tkt:')) {
      const [, action, id] = interaction.customId.split(':');
      if (action === 'open') return await ticketOpenButton(interaction, id);
      if (action === 'claim') return await claimTicket(interaction);
      if (action === 'close') return await closeTicketButton(interaction);
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith('tkt:')) {
      const [, action, id] = interaction.customId.split(':');
      if (action === 'setup') return await submitTicketSetup(interaction, id);
      if (action === 'answers') return await submitTicketAnswers(interaction, id);
      if (action === 'closemodal') return await closeTicketFlow(interaction, field(interaction, 'reason'));
    }
    if (interaction.isButton() && interaction.customId.startsWith('dapp:')) {
      const [, action, appId] = interaction.customId.split(':');
      return await handleDecision(interaction, action, appId);
    }
    if (interaction.isButton() && interaction.customId.startsWith('deal:apply:')) {
      return await dealApplyButton(interaction, interaction.customId.split(':')[2]);
    }
    if (interaction.isModalSubmit()) {
      const parts = interaction.customId.split(':');
      if (parts[0] === 'embed' && parts[1] === 'create') return await submitEmbedCreate(interaction, parts[2]);
      if (parts[0] === 'embed' && parts[1] === 'edit') return await submitEmbedEdit(interaction, parts[2], parts[3]);
      if (parts[0] === 'deal' && parts[1] === 'create') return await submitBrandDeal(interaction, parts[2]);
    }
    if (interaction.isButton()) {
      const [ns, action] = interaction.customId.split(':');
      if (ns !== 'verify') return;
      if (action === 'close') return await closeTicket(interaction);
      return await startVerification(interaction); // start, plus form/chat buttons left in old channels
    }
    if (interaction.isModalSubmit()) return await handleModal(interaction);
  } catch (err) {
    logError('interaction', err, { what: interaction.commandName || interaction.customId, user: interaction.user?.id });
    const msg = { content: OOPS, flags: EPHEMERAL };
    if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
    else await interaction.reply(msg).catch(() => {});
  }
});

client.on(Events.MessageCreate, async (message) => {
  try {
    await reactToReceipt(message);
    glowTicketAutoReply(message).catch((e) => console.error('[glow] auto-reply failed', e.message));
  } catch (err) {
    logError('message', err, { channel: message.channel?.id });
  }
});

process.on('unhandledRejection', (err) => logError('unhandled', err));

await client.login(config.token);
