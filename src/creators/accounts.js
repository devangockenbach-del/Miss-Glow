import { EmbedBuilder } from 'discord.js';
import { EPHEMERAL, OOPS, config, env } from '../core/config.js';
import { supabase } from '../core/db.js';
import { isStaffMember, log, requireStaff } from '../core/discord.js';
import { usd } from '../core/format.js';
import { parseHandle, parseHandles } from './validation.js';
import { rollDay, usage } from '../fastmoss/client.js';
import { lookupAccount } from '../fastmoss/gmv.js';
import { checkPriority, markPriorityPending } from '../priority.js';
import { markReferralVerified } from '../referrals.js';
import { verifyButtonRow } from '../verify.js';

export async function saveCreator(member, answers) {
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
export async function getAccounts(discordId) {
  if (!supabase) return [];
  const { data, error } = await supabase.from('creator_accounts').select('*').eq('discord_id', discordId)
    .order('is_primary', { ascending: false }).order('added_at', { ascending: true });
  if (error) throw error;
  return data || [];
}
// Returns the handles already connected to a DIFFERENT member
export async function takenHandles(handles, discordId) {
  if (!supabase || !handles.length) return [];
  const { data, error } = await supabase.from('creator_accounts').select('tiktok_handle,discord_id').in('tiktok_handle', handles);
  if (error) throw error;
  return (data || []).filter((r) => r.discord_id !== discordId).map((r) => r.tiktok_handle);
}
export async function setPrimary(discordId, handle) {
  await supabase.from('creator_accounts').update({ is_primary: false }).eq('discord_id', discordId);
  await supabase.from('creator_accounts').update({ is_primary: true }).eq('discord_id', discordId).eq('tiktok_handle', handle);
  await supabase.from('creators').update({ tiktok_handle: handle }).eq('discord_id', discordId);
}

export async function getCreatorHandle(discordId) {
  const accounts = await getAccounts(discordId);
  if (accounts.length) return accounts[0].tiktok_handle;
  if (!supabase) return null;
  const { data, error } = await supabase.from('creators').select('tiktok_handle').eq('discord_id', discordId).maybeSingle();
  if (error) throw error;
  return data?.tiktok_handle || null;
}

// ---------- /accounts ----------
// Team: connect handle(s) to a creator, create her profile if missing, give the Verified role
export async function cmdAccountsLink(interaction) {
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
    (async () => {
      if (!existing?.verified_at) await markPriorityPending(user.id);
      for (const h of handles.slice(0, 5)) await lookupAccount(user.id, h, () => { rollDay(); usage.global += 1; }, { suggest: true });
      await checkPriority(interaction.guild, user.id);
    })()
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

export async function cmdAccounts(interaction) {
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
export async function handleAutocomplete(interaction) {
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
