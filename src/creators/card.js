import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { EPHEMERAL, config, env } from '../core/config.js';
import { supabase } from '../core/db.js';
import { isStaffMember, log, requireStaff } from '../core/discord.js';
import { csvCell, trunc, ts, usd } from '../core/format.js';
import { getAccounts } from './accounts.js';
import { rollDay, usage } from '../fastmoss/client.js';
import { fmAccountLabel, growiGmvFor, lookupAccount } from '../fastmoss/gmv.js';
import { refreshOnboardingSubs } from '../firstGlow.js';

// ---------- Tiers (shared language across the server) ----------
export function tierFor(gmv) {
  const g = Number(gmv) || 0;
  if (g >= 15000) return { name: 'Main Character', emoji: '👑' };
  if (g >= 5000) return { name: 'It Girl', emoji: '💅' };
  if (g >= 1000) return { name: 'Rising Glow', emoji: '✨' };
  return { name: 'Glow Girl', emoji: '🎀' };
}
export const bestGmv = (creator) => (creator?.gmv_30d_fastmoss != null ? Number(creator.gmv_30d_fastmoss) : Number(creator?.gmv_30d_reported) || 0);
export const STATUS_EMOJI = { pending: '🕊️ Pending', approved: '👑 Approved', floater: '🎀 Floater', waitlisted: '⏳ Waitlisted', passed: '🤍 Passed' };

// ---------- /creator + "Creator card" right-click ----------
export async function buildCreatorCard(guild, userId) {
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

export async function cmdCreator(interaction, userId) {
  if (!requireStaff(interaction)) return;
  await interaction.deferReply({ flags: EPHEMERAL });
  return interaction.editReply(await buildCreatorCard(interaction.guild, userId));
}

export async function refreshCreatorCard(interaction, userId) {
  if (!isStaffMember(interaction.member)) return interaction.reply({ content: 'This one is for the Skinfluence team only.', flags: EPHEMERAL });
  await interaction.deferUpdate();
  const accounts = await getAccounts(userId).catch(() => []);
  for (const a of accounts.slice(0, 5)) {
    await lookupAccount(userId, a.tiktok_handle, () => { rollDay(); usage.global += 1; }, { fresh: true, suggest: true });
  }
  return interaction.editReply(await buildCreatorCard(interaction.guild, userId));
}

export async function cmdExport(interaction) {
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
