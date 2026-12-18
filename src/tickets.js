import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, ModalBuilder, PermissionFlagsBits as P, TextInputStyle } from 'discord.js';
import { EPHEMERAL, config } from './core/config.js';
import { supabase } from './core/db.js';
import { channelUrl, isStaffMember, postError, requireStaff } from './core/discord.js';
import { trunc } from './core/format.js';
import { EMBED_COLORS, field, parseMessageLink, pendingForms, stash, textRow } from './embeds.js';

// ---------- Custom ticket system ----------
export const BUTTON_STYLES = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };
export const DEFAULT_WELCOME = "Hey {user}, thanks for reaching out. The Glow Team will be with you shortly. While you wait, share as much detail as you can (screenshots help).";
export const panelCache = new Map();

export async function getPanel(id) {
  if (panelCache.has(id)) return panelCache.get(id);
  const { data } = await supabase.from('ticket_panels').select('*').eq('id', id).maybeSingle();
  if (data) panelCache.set(id, data);
  return data;
}
export function parseQuestions(raw) {
  return String(raw || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5).map((line) => {
    const optional = /\(optional\)/i.test(line);
    const text = line.replace(/\(optional\)/ig, '').trim();
    return { text, required: !optional };
  }).filter((q) => q.text);
}
export const questionsToText = (qs) => (qs || []).map((q) => `${q.text}${q.required ? '' : ' (optional)'}`).join('\n');
export function parseColor(hex, named) {
  const m = String(hex || '').trim().replace(/^#/, '').match(/^[0-9a-f]{6}$/i);
  if (m) return parseInt(m[0], 16);
  return EMBED_COLORS[named] ?? null;
}
export function isSupport(member, panel) {
  if (isStaffMember(member)) return true;
  return !!panel && [panel.support_role_id, panel.extra_role_id].filter(Boolean).some((r) => member.roles.cache.has(r));
}
export function panelButton(panel) {
  const b = new ButtonBuilder().setCustomId(`tkt:open:${panel.id}`).setLabel(panel.button_label.slice(0, 80))
    .setStyle(BUTTON_STYLES[panel.button_style] || ButtonStyle.Success);
  if (panel.button_emoji) b.setEmoji(panel.button_emoji);
  return b;
}

// Re-draws a panel message with every ticket type attached to it
export async function renderPanelMessage(guild, channelId, messageId) {
  const { data: panels } = await supabase.from('ticket_panels').select('*').eq('message_id', messageId).order('created_at');
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  const msg = channel ? await channel.messages.fetch(messageId).catch(() => null) : null;
  if (!msg) return null;
  if (!panels?.length) { await msg.delete().catch(() => {}); return null; }
  panels.forEach((p) => panelCache.set(p.id, p));
  return msg.edit(buildPanelPayload(panels));
}
export function buildPanelPayload(panels) {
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
export async function cmdTicketPanel(interaction) {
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

export async function submitTicketSetup(interaction, key) {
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
export async function ticketOpenButton(interaction, panelId) {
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

export async function submitTicketAnswers(interaction, panelId) {
  const panel = await getPanel(panelId);
  if (!panel) return interaction.reply({ content: 'This ticket type was removed.', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  const answers = (panel.questions || []).map((q, i) => ({ q: q.text, a: field(interaction, `q${i}`) }));
  return createTicket(interaction, panel, answers);
}

export async function createTicket(interaction, panel, answers) {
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
export const STAFF_CONTEXT_ROLE_NAMES = ['glow guide', 'glow guardian'];
export function staffContextRoleIds(guild, panel) {
  const ids = new Set([panel.support_role_id, panel.extra_role_id].filter(Boolean));
  guild.roles.cache.forEach((r) => {
    const n = r.name.toLowerCase();
    if (STAFF_CONTEXT_ROLE_NAMES.some((k) => n.includes(k))) ids.add(r.id);
  });
  return [...ids];
}
export async function postStaffContext(channel, panel, user, number, answers) {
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
export async function ticketFromChannel(channelId) {
  const { data } = await supabase.from('tickets').select('*').eq('channel_id', channelId).eq('status', 'open').maybeSingle();
  if (!data) return { ticket: null, panel: null };
  return { ticket: data, panel: data.panel_id ? await getPanel(data.panel_id) : null };
}

export async function claimTicket(interaction) {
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

export async function closeTicketButton(interaction) {
  const { ticket, panel } = await ticketFromChannel(interaction.channel.id);
  if (!ticket) return interaction.reply({ content: 'This isn\'t an open ticket 🙈', flags: EPHEMERAL });
  if (ticket.opener_id !== interaction.user.id && !isSupport(interaction.member, panel)) {
    return interaction.reply({ content: 'Only the person who opened this or the Glow Team can close it 💅', flags: EPHEMERAL });
  }
  const modal = new ModalBuilder().setCustomId('tkt:closemodal').setTitle('Close this ticket 🔒')
    .addComponents(textRow('reason', 'Reason (optional)', { style: TextInputStyle.Paragraph, max: 500, placeholder: 'Resolved! Sample re-shipped 📦' }));
  return interaction.showModal(modal);
}

export async function buildTranscript(channel) {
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

export async function closeTicketFlow(interaction, reason) {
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
export async function cmdTicket(interaction) {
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

export async function panelAutocomplete(interaction) {
  const q = String(interaction.options.getFocused() || '').toLowerCase();
  const { data } = await supabase.from('ticket_panels').select('id,button_label,channel_id').order('created_at');
  const choices = await Promise.all((data || []).map(async (p) => {
    const ch = interaction.guild.channels.cache.get(p.channel_id);
    return { name: `${p.button_label} (#${ch?.name || 'deleted-channel'})`.slice(0, 100), value: p.id };
  }));
  return interaction.respond(choices.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 25));
}
