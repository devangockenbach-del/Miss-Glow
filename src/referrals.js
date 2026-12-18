import { EmbedBuilder } from 'discord.js';
import { EPHEMERAL, OOPS, config } from './core/config.js';
import { supabase } from './core/db.js';
import { isStaffMember } from './core/discord.js';

// ---------- Invite referrals ----------
export const inviteUses = new Map(); // invite code -> uses, to spot which link a new member used
export let joinQueue = Promise.resolve();

export async function cacheInvites(guild) {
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
export function trackReferral(member) {
  joinQueue = joinQueue.then(() => detectReferral(member)).catch((e) => console.error('[invites] track failed', e));
}

export async function detectReferral(member) {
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

export async function markReferralLeft(member) {
  if (!supabase) return;
  await supabase.from('referrals').update({ left_at: new Date().toISOString() }).eq('invitee_id', member.id).is('left_at', null);
}

// Called when she finishes verification: counts toward her bestie's total + a little DM
export async function markReferralVerified(member) {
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

export async function referralBoard(sinceIso) {
  let q = supabase.from('referrals').select('inviter_id, verified_at').not('verified_at', 'is', null).is('left_at', null);
  if (sinceIso) q = q.gte('verified_at', sinceIso);
  const { data } = await q;
  const counts = new Map();
  for (const r of data || []) counts.set(r.inviter_id, (counts.get(r.inviter_id) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

export async function referralStats(userId) {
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

export async function getOrCreateInvite(guild, member) {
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

export function statsFields(s) {
  return [
    { name: '👑 Verified', value: String(s.verified), inline: true },
    { name: '⏳ Still verifying', value: String(s.pending), inline: true },
    { name: '🏆 Rank', value: s.rank ? `#${s.rank}` : '—', inline: true },
  ];
}

// /invite link | stats
export async function cmdInvite(interaction) {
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
export async function cmdInviteLeaderboard(interaction) {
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
