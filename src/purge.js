import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { EPHEMERAL } from './core/config.js';
import { isStaffMember, log, requireStaff } from './core/discord.js';
import { EMBED_COLORS, pendingForms, stash } from './embeds.js';

// ---------- /purge (staff only) ----------
export const purgingChannels = new Set();

export function parsePurgeAmount(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'all') return Infinity;
  const n = Number(s.replace(/[^0-9]/g, ''));
  return Number.isInteger(n) && n >= 1 && n <= 10000 ? n : null;
}

// Messages under 14 days old go in fast batches of 100. Older ones Discord only lets us delete one at a time.
export async function purgeMessages(channel, { limit, userId, keepPinned, onProgress }) {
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

export async function runPurge(interaction, p) {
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

export async function cmdPurge(interaction) {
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

export async function purgeButton(interaction, action, key) {
  if (!isStaffMember(interaction.member)) return interaction.reply({ content: 'This one is for the Skinfluence team only.', flags: EPHEMERAL });
  const p = pendingForms.get(key);
  if (!p) return interaction.update({ content: 'That expired. Run `/purge` again 🧹', embeds: [], components: [] });
  pendingForms.delete(key);
  if (action === 'cancel') return interaction.update({ content: 'Cancelled. Nothing was deleted 💕', embeds: [], components: [] });
  await interaction.update({ content: '🧹 Starting...', embeds: [], components: [] });
  return runPurge(interaction, p);
}

export async function purgeAutocomplete(interaction) {
  const typed = String(interaction.options.getFocused() || '').trim();
  const options = ['All', '10', '25', '50', '100', '500'];
  const n = parsePurgeAmount(typed);
  const list = n && n !== Infinity && !options.includes(String(n)) ? [String(n), ...options] : options;
  return interaction.respond(list
    .filter((o) => !typed || o.toLowerCase().startsWith(typed.toLowerCase()) || o === String(n))
    .map((o) => ({ name: o === 'All' ? 'All (wipe the whole channel)' : `${o} messages`, value: o })));
}
