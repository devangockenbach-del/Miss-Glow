import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, LabelBuilder, ModalBuilder, PermissionFlagsBits as P, TextInputBuilder, TextInputStyle } from 'discord.js';
import { EPHEMERAL, config, env } from './core/config.js';
import { supabase } from './core/db.js';
import { channelUrl, client, isStaffMember, log, logError, requireStaff } from './core/discord.js';
import { csvCell, sleep } from './core/format.js';
import { saveCreator, takenHandles } from './creators/accounts.js';
import { QUESTIONS } from './creators/validation.js';
import { rollDay, usage } from './fastmoss/client.js';
import { fmSummaryField, lookupAccount } from './fastmoss/gmv.js';
import { glowCard, glowEvent, glowLine, glowNextStart } from './firstGlow.js';
import { checkPriority, markPriorityPending } from './priority.js';
import { markReferralVerified } from './referrals.js';

// ---------- Helpers ----------
export const isVerifyChannel = (channel) => String(channel?.topic || '').startsWith('verify:');

// ---------- Messages ----------
const PHONE_LINE = '📱 Your phone number for 1:1 brand matchmaking, so our team can reach you personally when a deal fits (optional, no mass texts)';
export function buildStartHereMessage() {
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
      PHONE_LINE,
      '',
      'Takes about a minute.',
    ].join('\n'))
    .setFooter({ text: 'Skinfluence • Big goals look good on you.' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('verify:start').setLabel('Verify me').setEmoji('💖').setStyle(ButtonStyle.Success),
  );
  return { embeds: [embed], components: [row] };
}

export async function sendWelcomeDM(member) {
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
export const pendingVerify = new Map(); // userId -> last answers typed, so a fix-up keeps what she already wrote
export async function getCreatorRow(discordId) {
  if (!supabase) return null;
  const { data } = await supabase.from('creators').select('discord_id, verified_at').eq('discord_id', discordId).maybeSingle();
  return data || null;
}
export const isVerifiedCreator = async (discordId) => Boolean((await getCreatorRow(discordId))?.verified_at);

export function verifyModal(prefill = {}) {
  const input = (id, label, placeholder, max, { required = true, description } = {}) => {
    const t = new TextInputBuilder().setCustomId(id).setPlaceholder(placeholder)
      .setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(max);
    if (prefill[id]) t.setValue(String(prefill[id]).slice(0, max));
    const row = new LabelBuilder().setLabel(label).setTextInputComponent(t);
    return description ? row.setDescription(description) : row;
  };
  return new ModalBuilder()
    .setCustomId('verify:modal')
    .setTitle("Let's get you verified")
    .addLabelComponents(
      input('name', 'Your first name', 'Jess', 40),
      input('handles', 'TikTok handle(s), main first, comma between', '@glowwithjess, @jessbackup', 400),
      input('phone', 'Phone for 1:1 brand matchmaking (optional)', '(305) 555-0123', 25, {
        required: false,
        description: 'So our team can reach you personally when a brand deal fits you. No mass texts, ever.',
      }),
    );
}
export const verifyButtonRow = (label = 'Verify me') => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('verify:start').setLabel(label).setEmoji('💖').setStyle(ButtonStyle.Success),
);

// Verify button (and the old in-channel buttons): open the form, or confirm she's already in
export async function startVerification(interaction) {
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
export async function closeTicket(interaction) {
  await interaction.reply({ content: 'Closing this channel in 5 seconds 👋' });
  setTimeout(() => interaction.channel.delete('Ticket closed').catch(() => {}), 5000);
}

export async function handleModal(interaction) {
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

export async function completeOnboarding(guild, member, answers) {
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
      await markPriorityPending(member.id);
      const per = [];
      for (const h of answers.handles.slice(0, 5)) {
        per.push(await lookupAccount(member.id, h, () => { rollDay(); usage.global += 1; }, { suggest: true }));
      }
      fields.push({ name: '💸 FastMoss GMV (28d)', value: await fmSummaryField(per, member.user.username), inline: true });
      checkPriority(guild, member.id);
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

// ---------- /unverified: team-only count + CSV of members who haven't verified ----------
export async function cmdUnverified(interaction) {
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

// ---------- Verification upkeep ----------
// Old per-creator verify channels: delete any older than 30 minutes (the pop-up form doesn't make new ones).
// Mismatch report: members with a creator profile but no Verified role (staff may have removed it on purpose,
// so it's reported, not changed). Tapping Verify gives the role back to anyone with a profile.
export async function verifyUpkeep(guild) {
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

// Refresh the #start-here panel copy if its text is out of date
export async function refreshStartHerePanel(guild) {
  const ch = await guild.channels.fetch(config.startHereChannelId).catch(() => null);
  if (!ch) return;
  const msgs = await ch.messages.fetch({ limit: 50 }).catch(() => null);
  for (const m of msgs?.values() || []) {
    if (m.author.id !== client.user.id) continue;
    const hasVerify = m.components?.some((row) => row.components?.some((c) => c.customId === 'verify:start'));
    if (!hasVerify) continue;
    if (!String(m.embeds?.[0]?.description || '').includes(PHONE_LINE)) {
      await m.edit(buildStartHereMessage()).catch((e) => logError('start-here', e));
      console.log('[verify] #start-here panel updated to the current copy');
    }
  }
}

// /setup-start-here: admins post the verify panel in the current channel
export async function cmdSetupStartHere(interaction) {
  if (!interaction.memberPermissions.has(P.Administrator)) {
    return interaction.reply({ content: 'Admins only.', flags: EPHEMERAL });
  }
  await interaction.channel.send(buildStartHereMessage());
  return interaction.reply({ content: 'Start-here panel posted ✨', flags: EPHEMERAL });
}
