import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, ModalBuilder, PermissionFlagsBits as P, TextInputStyle } from 'discord.js';
import { brandName, brandStats } from './brandStats.js';
import { EPHEMERAL, OOPS, config, env } from './core/config.js';
import { allRows, supabase } from './core/db.js';
import { channelUrl, findChannel, isStaffMember, log, logError, postError, requireStaff } from './core/discord.js';
import { formatEndDate, parseEndDate } from './core/endDate.js';
import { compact, money, trunc, usd } from './core/format.js';
import { getAccounts } from './creators/accounts.js';
import { field, imageFile, parseMessageLink, pendingForms, pingPayload, stash, textRow } from './embeds.js';
import { rollDay, usage } from './fastmoss/client.js';
import { fmSummaryField, lookupAccount, savedResult } from './fastmoss/gmv.js';
import { verifyButtonRow } from './verify.js';
import { YAP_CHANNEL_ID, dropFooter } from './drops.js';

const applyByField = (deal) => ({
  name: '⏰ Apply by',
  value: deal.ends_at ? `${deal.deadline} (<t:${Math.floor(new Date(deal.ends_at) / 1000)}:R>)` : deal.deadline.slice(0, 1024),
  inline: true,
});

// /brand-deal
export function buildDealEmbed(deal, imageName) {
  const embed = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setAuthor({ name: '💌 NEW BRAND DEAL' })
    .setDescription(`# ${deal.title}\n\n${deal.description}`)
    .setFooter({ text: 'One tap to apply. Big goals look good on you 💖' });
  if (deal.requirements) embed.addFields({ name: '🎀 The details', value: deal.requirements.slice(0, 1024) });
  if (deal.deadline) embed.addFields(applyByField(deal));
  if (imageName) embed.setImage(`attachment://${imageName}`);
  return embed;
}

export async function cmdBrandDeal(interaction) {
  if (!requireStaff(interaction)) return;
  const att = interaction.options.getAttachment('image');
  if (att && !att.contentType?.startsWith('image/')) {
    return interaction.reply({ content: 'That needs to be an image file (PNG, JPG or GIF).', flags: EPHEMERAL });
  }
  // Checked before the form opens, so a typo never costs anyone a filled-out form
  const endText = interaction.options.getString('end_date');
  const end = endText ? parseEndDate(endText) : null;
  if (end?.error) return interaction.reply({ content: end.error, flags: EPHEMERAL });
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
    endsAt: end?.date.toISOString() || null,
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
      textRow('acceptance', 'Acceptance message ({user}, {deal} work)', {
        style: TextInputStyle.Paragraph, max: 2000,
        value: DEFAULT_ACCEPTANCE,
      }),
    );
  return interaction.showModal(modal);
}

export async function submitBrandDeal(interaction, key) {
  const p = pendingForms.get(key);
  if (!p) return interaction.reply({ content: 'That form expired. Run `/brand-deal` again 💕', flags: EPHEMERAL });
  if (!supabase) return interaction.reply({ content: 'Brand deals need the database connected 🙈', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });

  const deal = {
    title: field(interaction, 'title'),
    description: field(interaction, 'description'),
    requirements: field(interaction, 'requirements') || null,
    deadline: p.endsAt ? formatEndDate(new Date(p.endsAt)) : null,
    ends_at: p.endsAt,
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
      p.endsAt ? `✅ Closes by itself ${deal.deadline}, then I'll post in <#${YAP_CHANNEL_ID}>` : '➖ No end date (stays open until you run `/close-deal`)',
      p.links.campaign_link ? '✅ Campaign registration link' : '➖ No campaign link',
      p.links.trybe_link ? '✅ Trybe link' : '➖ No Trybe link',
      p.links.whatsapp_link ? '✅ WhatsApp group link' : '➖ No WhatsApp link',
      p.approvalRoleId ? `✅ Approved creators and floaters get <@&${p.approvalRoleId}>` : '➖ No role on approval',
      p.dealRoomCategoryId ? `✅ Private deal room opens in <#${p.dealRoomCategoryId}>` : '➖ No deal rooms (acceptance goes by DM)',
    ].join('\n');
    return interaction.editReply({
      content: `Brand deal is live in <#${p.postChannelId}> 💌 [Jump to it](${msg.url})\nApplications will land in <#${p.submissionsChannelId}> with Approve / Floater / Pass buttons.\n\n**Setup:**\n${setup}\n\nClose it anytime with \`/close-deal\` and the message link.`,
    });
  } catch (err) {
    console.error('[deal] post failed', err);
    await supabase.from('brand_deals').delete().eq('id', saved.id);
    return interaction.editReply({ content: postError(err, p.postChannelId) });
  }
}

// One-tap apply: everything we need is already on her profile
export async function dealApplyButton(interaction, dealId) {
  if (!supabase) return interaction.reply({ content: OOPS, flags: EPHEMERAL });
  if (!interaction.member.roles.cache.has(config.verifiedRoleId) && !isStaffMember(interaction.member)) {
    return interaction.reply({ content: 'Verify first to apply for brand deals. It takes about a minute.', components: [verifyButtonRow()], flags: EPHEMERAL });
  }
  await interaction.deferReply({ flags: EPHEMERAL });
  const [{ data: deal }, { data: creator }] = await Promise.all([
    supabase.from('brand_deals').select('*').eq('id', dealId).maybeSingle(),
    supabase.from('creators').select('*').eq('discord_id', interaction.user.id).maybeSingle(),
  ]);
  if (!deal || deal.status !== 'open' || (deal.ends_at && new Date(deal.ends_at) <= new Date())) {
    return interaction.editReply({ content: 'This deal just closed. More are on the way, so keep an eye on the channel 💌' });
  }
  if (!creator) {
    return interaction.editReply({ content: "I just need your TikTok handle to finish your creator profile 🎀 Tap below, it takes 20 seconds, then apply again.", components: [verifyButtonRow('Finish my profile')] });
  }

  const { data: application, error } = await supabase.from('deal_applications')
    .insert({ deal_id: dealId, discord_id: interaction.user.id, phone: creator.contact_value || null })
    .select('id').single();
  if (error?.code === '23505') {
    return interaction.editReply({ content: "You've already applied to this one. You'll hear from me in your DMs either way 💌" });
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
      "💌 You'll hear from me right here in your DMs either way",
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
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(`New application 💌 ${trunc(deal.title, 200)}`)
    .addFields(
      { name: 'Creator', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Name', value: creator?.full_name || 'Not on file', inline: true },
      { name: 'TikTok', value: '-' },
      { name: 'Phone', value: phone.value, inline: true },
      { name: 'Reported 30d GMV', value: creator?.gmv_30d_reported != null ? money(creator.gmv_30d_reported) : 'Not on file', inline: true },
      { name: 'FastMoss 28d GMV', value: '-', inline: true },
    )
    .setTimestamp();
  await applyCardStats(embed, handles, perAccount, interaction.user.username, creator);
  if (deal.message_id) embed.addFields({ name: 'Deal post', value: `[View the deal](https://discord.com/channels/${interaction.guild.id}/${deal.post_channel_id}/${deal.message_id})` });

  const subChannel = await interaction.guild.channels.fetch(deal.submissions_channel_id).catch(() => null);
  if (subChannel) {
    await subChannel.send({ embeds: [embed], components: [decisionRow(application.id)], allowedMentions: { parse: [] } }).then((m) =>
      supabase.from('deal_applications').update({
        submission_channel_id: m.channel.id, submission_message_id: m.id, gmv_stale: perAccount.some((r) => r.status === 'error'),
      }).eq('id', application.id),
    ).catch(async (err) => {
      console.error('[deal] submission post failed', err);
      await log(interaction.guild, { content: `⚠️ Couldn't post an application to <#${deal.submissions_channel_id}>. Give Miss Glow access to that channel.`, embeds: [embed] });
    });
  } else {
    await log(interaction.guild, { content: '⚠️ Submissions channel for this deal no longer exists.', embeds: [embed] });
  }
}

// Fills in the TikTok and GMV fields on an application card, leaving every other field alone.
// Used when the card is first posted and again when a failed FastMoss lookup recovers.
export async function applyCardStats(embed, handles, results, discordUsername, creator = null) {
  const fm = results.find((r) => r.stats)?.stats.row || {};
  const cs = fm.commerce_summary || {};
  const single = handles.length <= 1;
  const tiktok = {
    name: single ? 'TikTok' : `TikTok accounts (${handles.length})`,
    value: handles.map((h, i) => {
      const st = results.find((r) => r.handle === h)?.stats;
      const followers = st?.row.creator?.follower_count;
      return `[@${h}](https://www.tiktok.com/@${h})${i === 0 && !single ? ' ⭐' : ''}${st ? ` · ${usd(st.gmv28)}` : ''}${followers != null ? ` · ${compact(followers)} followers` : ''}`;
    }).join('\n').slice(0, 1024) || 'Not on file',
    inline: single,
  };
  const gmv = {
    name: 'FastMoss 28d GMV',
    value: results.length ? await fmSummaryField(results, discordUsername)
      : creator?.gmv_30d_fastmoss != null ? `${usd(creator.gmv_30d_fastmoss)} (last check)` : 'Not checked yet',
    inline: true,
  };
  const extra = single && fm.commerce_summary ? [
    { name: 'Followers', value: compact(fm.creator?.follower_count), inline: true },
    { name: 'Avg views', value: compact(cs.video_avg_play_count), inline: true },
    { name: 'Engagement', value: `${Number(cs.engagement_rate_percent || 0).toFixed(2)}%`, inline: true },
  ] : [];
  const fields = (embed.data.fields || []).filter((f) => !['Followers', 'Avg views', 'Engagement'].includes(f.name));
  embed.setFields(...fields.flatMap((f) => (/^TikTok( accounts \(\d+\))?$/.test(f.name) ? [tiktok] : f.name === gmv.name ? [gmv, ...extra] : [f])));
  if (fm.creator?.avatar) embed.setThumbnail(fm.creator.avatar);
  return embed;
}

// Cards posted while FastMoss was down get their numbers once every account has an answer.
// Reads saved results only, so it costs no FastMoss credits. Runs after each recheck.
export async function refreshStaleCards(guild) {
  if (!supabase) return;
  const { data: apps, error } = await supabase.from('deal_applications')
    .select('id, discord_id, submission_channel_id, submission_message_id')
    .eq('gmv_stale', true).in('status', ['pending', 'waitlisted', 'floater']).order('id').limit(100);
  if (error) throw error;
  const byCreator = Map.groupBy(apps || [], (a) => a.discord_id);
  let updated = 0;
  for (const [discordId, cards] of byCreator) {
    const accounts = (await getAccounts(discordId)).slice(0, 5);
    if (!accounts.length || accounts.some((a) => !a.fm_status || a.fm_status === 'error')) continue;
    const { data: creator } = await supabase.from('creators').select('discord_username').eq('discord_id', discordId).maybeSingle();
    for (const card of cards) {
      try {
        const channel = await guild.channels.fetch(card.submission_channel_id);
        const message = await channel.messages.fetch({ message: card.submission_message_id, force: true });
        const embed = EmbedBuilder.from(message.embeds[0]);
        await applyCardStats(embed, accounts.map((a) => a.tiktok_handle), accounts.map(savedResult), creator?.discord_username);
        await message.edit({ embeds: [embed] });
        updated += 1;
      } catch (err) {
        if (![10003, 10008].includes(err?.code)) { logError('deal-refresh', err, { app: card.id }); continue; } // deleted card or channel: nothing to update
      }
      await supabase.from('deal_applications').update({ gmv_stale: false }).eq('id', card.id);
    }
  }
  if (updated) console.log(`[deal] ${updated} application card(s) updated with recovered GMV`);
}

// ---------- Approve / Waitlist / Pass ----------
export const DEFAULT_ACCEPTANCE = "Congrats {user}! You've been selected for **{deal}** 👑\nWe're so excited to have you on this one. Complete the steps below so we can get you set up 💖";

export const FLOATER_ACCEPTANCE = "Congrats {user}! You're in on **{deal}** as a floater 🎀\nFloaters are performance-only: you earn commission on your sales, with no retainer. You still get free samples and a spot in the brand's coaching chat, and floaters who post consistently are first in line when a retainer spot opens up.\nComplete the steps below to get set up 💖";

// status: pending | waitlisted | floater | approved | passed. Floaters can still be upgraded with Approve.
export function decisionRow(appId, { status = 'pending' } = {}) {
  const final = ['approved', 'passed'].includes(status);
  const floater = status === 'floater';
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`dapp:approve:${appId}`).setLabel(floater ? 'Upgrade to retainer' : 'Approve').setEmoji('👑').setStyle(ButtonStyle.Success).setDisabled(final),
    new ButtonBuilder().setCustomId(`dapp:floater:${appId}`).setLabel('Floater').setEmoji('🎀').setStyle(ButtonStyle.Primary).setDisabled(final || floater),
    new ButtonBuilder().setCustomId(`dapp:pass:${appId}`).setLabel('Pass').setEmoji('🤍').setStyle(ButtonStyle.Danger).setDisabled(final || floater),
  );
}

export function acceptancePayload(deal, member, creator, { floater = false } = {}) {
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

export function passPayload(deal, member, creator) {
  const name = creator?.full_name?.trim().split(/\s+/)[0] || member.displayName;
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle('An update on your application 💌')
    .setDescription([
      `Hi ${name}, thank you for applying to the **${brandName(deal.title)}** campaign. We weren't able to offer you a spot on this one.`,
      '',
      'Spots are limited and every campaign needs a different mix of creators, so this decision only applies to this campaign.',
      '',
      "You're welcome to apply to any other deal that catches your eye, and new ones go up regularly. We'd love to see your name again 💖",
    ].join('\n'))
    .setFooter({ text: 'Skinfluence • Big goals look good on you.' });
  const button = new ButtonBuilder().setLabel('See open deals').setEmoji('✨').setStyle(ButtonStyle.Link)
    .setURL(`https://discord.com/channels/${config.guildId}/${deal.post_channel_id}`);
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)] };
}

export const DECISION_STYLE = {
  approved: { color: 0x57f287, label: '👑 Approved' },
  waitlisted: { color: 0xf8e7ea, label: '⏳ Waitlisted' },
  floater: { color: 0xd8a7b1, label: '🎀 Floater (performance only)' },
  passed: { color: 0x2e2a28, label: '🤍 Passed' },
};

export async function handleDecision(interaction, action, appId) {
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

  if (status === 'passed') {
    if (!member) notes.push("⚠️ She's no longer in the server, so no DM was sent");
    else {
      const dm = await member.send(passPayload(deal, member, creator)).then(() => true).catch(() => false);
      notes.push(dm ? '💌 Pass DM sent' : '⚠️ Her DMs are closed, so she was not notified');
    }
  }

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

const closedRow = (dealId) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`deal:apply:${dealId}`).setLabel('Applications closed').setEmoji('🔒').setStyle(ButtonStyle.Secondary).setDisabled(true),
);

// /close-deal with an end_date: set or change when an open deal closes itself
async function scheduleClose(interaction, msg, dealId, date) {
  const deal = { ends_at: date.toISOString(), deadline: formatEndDate(date) };
  const { data, error } = await supabase.from('brand_deals').update(deal).eq('id', dealId).eq('status', 'open').select('id');
  if (error) throw error;
  if (!data.length) return interaction.editReply({ content: 'That deal is already closed.' });
  const embed = EmbedBuilder.from(msg.embeds[0]);
  embed.setFields(...(embed.data.fields || []).filter((f) => f.name !== '⏰ Apply by'), applyByField(deal));
  const shown = await msg.edit({ embeds: [embed] }).then(() => true).catch(() => false);
  return interaction.editReply({ content: `Set ✨ That deal closes by itself **${deal.deadline}**, then I'll post in <#${YAP_CHANNEL_ID}>.${shown ? '' : "\n⚠️ I couldn't update the date shown on the post."}` });
}

export function dealClosedNotice(deal, guildId) {
  const embed = new EmbedBuilder().setColor(config.colors.mauve)
    .setDescription([
      `🔒 **Applications for ${brandName(deal.title)} are now closed.**`,
      '',
      "Thank you to everyone who applied 💖 Our team reviews every application by hand, and you'll hear from me in your DMs either way.",
      '',
      'Missed this one? New deals go up regularly, so keep an eye on the channel ✨',
    ].join('\n'))
    .setFooter(dropFooter);
  const button = new ButtonBuilder().setLabel('See open deals').setEmoji('💌').setStyle(ButtonStyle.Link).setURL(channelUrl(guildId, deal.post_channel_id));
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)], allowedMentions: { parse: [] } };
}

// Runs every minute. Flipping open -> closed in one update means each deal is announced once,
// and deals that ended while the bot was offline are picked up at the next run.
export async function closeEndedDeals(guild) {
  if (!supabase) return;
  const { data: ended, error } = await supabase.from('brand_deals').update({ status: 'closed' })
    .eq('status', 'open').lte('ends_at', new Date().toISOString()).select('*');
  if (error) throw error;
  for (const deal of ended) {
    try {
      const channel = await guild.channels.fetch(deal.post_channel_id);
      const msg = await channel.messages.fetch(deal.message_id);
      await msg.edit({ components: [closedRow(deal.id)] });
    } catch (err) { logError('deal-close-post', err, { deal: deal.id }); }
    try {
      const yap = findChannel(guild, 'GIRL_TALK_CHANNEL_ID', 'yap', YAP_CHANNEL_ID);
      if (!yap) throw new Error("can't find #yap");
      await yap.send(dealClosedNotice(deal, guild.id));
    } catch (err) { logError('deal-close-yap', err, { deal: deal.id }); }
    console.log(`[deal] closed at end date: ${deal.id}`);
  }
}

// Shows the team exactly how their end date will be read while they type
export async function endDateAutocomplete(interaction) {
  const typed = String(interaction.options.getFocused() || '');
  const options = (typed ? [typed] : ['tomorrow', 'friday', 'sunday']).map((t) => parseEndDate(t)).filter((r) => r.date);
  return interaction.respond(options.map(({ date }) => {
    const label = formatEndDate(date);
    const year = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric' }).format(date);
    return { name: label, value: label.replace(' at ', ` ${year} at `) };
  }));
}

// /close-deal
export async function cmdCloseDeal(interaction) {
  if (!requireStaff(interaction)) return;
  const ids = parseMessageLink(interaction.options.getString('message_link'));
  if (!ids) return interaction.reply({ content: 'Paste the deal message link: right-click it → Copy Message Link 💕', flags: EPHEMERAL });
  const endText = interaction.options.getString('end_date');
  const end = endText ? parseEndDate(endText) : null;
  if (end?.error) return interaction.reply({ content: end.error, flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  const channel = await interaction.guild.channels.fetch(ids.channelId).catch(() => null);
  const msg = channel ? await channel.messages.fetch(ids.messageId).catch(() => null) : null;
  const btn = msg?.components?.flatMap((r) => r.components).find((c) => c.customId?.startsWith('deal:apply:'));
  if (!btn) return interaction.editReply({ content: "That message isn't a brand deal I posted 🙈" });
  const dealId = btn.customId.split(':')[2];
  if (end) return scheduleClose(interaction, msg, dealId, end.date);
  const { error } = await supabase.from('brand_deals').update({ status: 'closed' }).eq('id', dealId);
  if (error) throw error;
  const { count } = await supabase.from('deal_applications').select('id', { count: 'exact', head: true }).eq('deal_id', dealId);
  await msg.edit({ components: [closedRow(dealId)] });
  return interaction.editReply({ content: `Closed ✨ That deal got **${count ?? 0}** application${count === 1 ? '' : 's'}.` });
}

// /app-stats: applications per brand. Staff applications (tests) don't count.
export async function cmdAppStats(interaction) {
  if (!requireStaff(interaction)) return;
  await interaction.deferReply({ flags: EPHEMERAL });
  const [deals, applications, creators, staff] = await Promise.all([
    allRows(() => supabase.from('brand_deals').select('id, title, submissions_channel_id').order('id')),
    allRows(() => supabase.from('deal_applications').select('id, deal_id, discord_id, status').order('id')),
    allRows(() => supabase.from('creators').select('discord_id, gmv_30d_fastmoss').order('discord_id')),
    allRows(() => supabase.from('discord_members').select('discord_id').eq('is_staff', true).order('discord_id')),
  ]);
  const stats = brandStats({
    deals,
    applications,
    gmvById: new Map(creators.map((c) => [c.discord_id, c.gmv_30d_fastmoss])),
    staffIds: new Set(staff.map((s) => s.discord_id)),
  });
  if (!stats.length) return interaction.editReply({ content: 'No brand deal applications yet.' });

  const blocks = stats.map((s) => [
    `**${s.brand}** · ${s.applications} application${s.applications === 1 ? '' : 's'}`,
    `Avg GMV: ${s.avgGmv == null ? 'none on file' : `**${usd(s.avgGmv)}** (${s.withGmv} of ${s.creators} creators)`}`,
    `Accepted: **${s.accepted}**${s.floaters ? ` (${s.floaters} floater${s.floaters === 1 ? '' : 's'})` : ''} · Pending: **${s.pending}**`,
  ].join('\n'));
  const pages = [''];
  for (const b of blocks) {
    if (pages.at(-1).length + b.length > 3800) pages.push('');
    pages[pages.length - 1] += `${b}\n\n`;
  }
  const sum = (k) => stats.reduce((t, s) => t + s[k], 0);
  const embeds = pages.map((p) => new EmbedBuilder().setColor(config.colors.mauve).setDescription(p.trim()));
  embeds[0].setTitle('Brand deal applications 💌');
  embeds.at(-1).setFooter({ text: `${sum('applications')} applications total. ${sum('waitlisted')} waitlisted and ${sum('passed')} passed aren't listed above. GMV is the last 28 days across each creator's linked TikToks, from their latest check.` });
  await interaction.editReply({ embeds: [embeds[0]] });
  for (const e of embeds.slice(1)) await interaction.followUp({ embeds: [e], flags: EPHEMERAL });
}

export async function dealAutocomplete(interaction) {
  const q = String(interaction.options.getFocused() || '').toLowerCase();
  const { data } = await supabase.from('brand_deals').select('id, title, status').order('created_at', { ascending: false }).limit(50);
  return interaction.respond((data || [])
    .filter((d) => d.title.toLowerCase().includes(q))
    .slice(0, 25)
    .map((d) => ({ name: `${d.status === 'open' ? '🟢' : '🔒'} ${d.title}`.slice(0, 100), value: d.id })));
}
