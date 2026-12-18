import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { EPHEMERAL, config } from './core/config.js';
import { supabase } from './core/db.js';
import { channelUrl, isStaffMember, log } from './core/discord.js';
import { HOUR, sleep, unixTs } from './core/format.js';

// ---------- Onboarding event (who tapped Interested) ----------
export const onboardingEventId = () => (String(config.onboardingCallUrl).match(/events\/\d+\/(\d+)/) || [])[1] || null;
export let onboardingSubs = { at: 0, ids: new Set(), event: null };

export async function refreshOnboardingSubs(guild, maxAgeMs = 30 * 60 * 1000) {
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

// ---------- The First Glow (Friday group welcome session) ----------
// Optional. Nothing is gated on it. Session times come from the Discord event, so editing the event updates everything.
export const GLOW_STAGE_ID = '1579619533298204843';
export const GLOW_TZ = 'America/New_York';
export const GLOW_MINUTES = 10;
export const glowDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: GLOW_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const glowHour = (d) => Number(new Intl.DateTimeFormat('en-US', { timeZone: GLOW_TZ, hour: 'numeric', hourCycle: 'h23' }).format(d));

export async function glowEvent(guild, maxAgeMs = 5 * 60 * 1000) {
  const subs = await refreshOnboardingSubs(guild, maxAgeMs);
  return subs?.event || null;
}

export function glowNextStart(event) {
  const s = event?.scheduledStartAt;
  if (!s) return null;
  let t = new Date(s).getTime();
  while (t < Date.now() - 3 * HOUR) t += 7 * 24 * HOUR;
  return new Date(t);
}

export function glowLine(start) {
  const when = start ? `<t:${unixTs(start)}:F>` : 'every Friday';
  return `Want the inside scoop first? Join **The First Glow**, our live group welcome session with Ashley, ${when}. No booking, no 1:1. Save your seat below and join when it starts 🎧`;
}

export function glowCard(start, { intro } = {}) {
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

export function glowCalendarUrl(start) {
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

export function glowLinks(start) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('Join the room').setEmoji('🎀').setStyle(ButtonStyle.Link).setURL(channelUrl(config.guildId, GLOW_STAGE_ID)),
    new ButtonBuilder().setLabel('Add to my calendar').setEmoji('📅').setStyle(ButtonStyle.Link).setURL(glowCalendarUrl(start)),
  );
}

export function glowConfirm(start) {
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

export function glowReminder(start) {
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

export function glowThanks() {
  return {
    embeds: [new EmbedBuilder().setColor(config.colors.mauve).setTitle('So glad you came 💖')
      .setDescription("Thanks for joining The First Glow. When you see a brand deal that fits you, apply, and open a ticket anytime you need us ✨")
      .setFooter({ text: 'Skinfluence • Pretty ambitious.' })],
  };
}

export function onboardingNudge(member, creator, event) {
  const name = creator?.full_name?.split(' ')[0] || member.user.globalName || member.user.username;
  return glowCard(glowNextStart(event), { intro: `Hey ${name} 👑 You're verified, so brand deals are already open to you. One more perk if you want it:` });
}

// Anyone who already saved a seat, skipped, or attended never gets the onboarding nudge
export async function glowKnownIds() {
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

export async function glowSeat(interaction) {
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

export async function glowSkip(interaction) {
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

export async function cmdFirstGlow(interaction) {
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
export async function glowRemind(guild, start) {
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
export const glowMinutes = new Map();
export async function glowTrackAttendance(guild, start) {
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
export async function glowFollowUp(guild) {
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

export let glowRunning = false;
export async function glowTick(guild) {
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
export const glowRepliedTickets = new Set();
export const GLOW_ASK = /onboard|welcome call|first glow|(book|schedul|set ?up|join)\w*\s+(a|my|the|an|our)?\s*(call|session)/i;
export async function glowTicketAutoReply(message) {
  if (!supabase || !message.guild || message.author.bot || !GLOW_ASK.test(message.content || '')) return;
  if (glowRepliedTickets.has(message.channel.id)) return;
  if (message.member && isStaffMember(message.member)) return;
  const { data: ticket } = await supabase.from('tickets').select('id').eq('channel_id', message.channel.id).eq('status', 'open').maybeSingle();
  if (!ticket) return;
  glowRepliedTickets.add(message.channel.id);
  const start = glowNextStart(await glowEvent(message.guild).catch(() => null));
  await message.reply({ ...glowCard(start, { intro: "No booking needed. Here's how it works 👇" }), allowedMentions: { repliedUser: false } });
}
