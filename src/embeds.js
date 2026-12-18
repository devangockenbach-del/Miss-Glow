import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { EPHEMERAL, config } from './core/config.js';
import { postError, requireStaff } from './core/discord.js';

// ---------- Team tools: custom embeds + brand deals ----------
export const EMBED_COLORS = { mocha: 0x8b5e56, mauve: 0xd4a5b4, blush: 0xf8e7ea, nude: 0xe7c9bd, charcoal: 0x2e2a28 };
export const pendingForms = new Map();

export function stash(data) {
  const key = Math.random().toString(36).slice(2, 10);
  pendingForms.set(key, data);
  setTimeout(() => pendingForms.delete(key), 30 * 60 * 1000);
  return key;
}
export function textRow(id, label, { placeholder, style = TextInputStyle.Short, required = false, max = 256, value } = {}) {
  const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
  if (placeholder) input.setPlaceholder(placeholder);
  if (value) input.setValue(String(value).slice(0, max));
  return new ActionRowBuilder().addComponents(input);
}
export function field(interaction, id) {
  try { return interaction.fields.getTextInputValue(id).trim(); } catch { return ''; }
}
export function parseButton(raw) {
  if (!raw) return null;
  const [label, url] = raw.split('|').map((x) => x.trim());
  if (!label || !/^https?:\/\/\S+$/i.test(url || '')) return null;
  return { label: label.slice(0, 80), url };
}
export function pingPayload(ping) {
  if (ping === 'everyone') return { content: '@everyone', allowedMentions: { parse: ['everyone'] } };
  if (ping === 'here') return { content: '@here', allowedMentions: { parse: ['everyone'] } };
  return { allowedMentions: { parse: [] } };
}
export function imageFile(att) {
  if (!att) return null;
  const ext = (att.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  return { url: att.url, name: `skinfluence-${Date.now()}.${ext}` };
}
export function parseMessageLink(link) {
  const m = String(link || '').match(/channels\/(\d+)\/(\d+)\/(\d+)/);
  return m ? { channelId: m[2], messageId: m[3] } : null;
}

// /embed
export async function cmdEmbed(interaction) {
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

export async function submitEmbedCreate(interaction, key) {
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

export async function postCustomEmbed(interaction, p, { title, body, footer, rawButton }, key) {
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
export async function cmdEmbedEdit(interaction) {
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

export async function submitEmbedEdit(interaction, channelId, messageId) {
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
