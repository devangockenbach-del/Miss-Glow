import { EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { EPHEMERAL, config } from './core/config.js';
import { getSync, setSync, supabase } from './core/db.js';

// ---------- Join alerts ----------
// /joins set picks a team channel; every new member gets called out there the moment they join (before verifying).
// The channel is saved in sync_state so it survives restarts.
export async function announceJoin(member) {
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
export async function cmdJoins(interaction) {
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
