import { EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { EPHEMERAL, config, missing } from './core/config.js';
import { supabase } from './core/db.js';
import { log, requireStaff } from './core/discord.js';

// ---------- Campaign roles: brand channel access for creators on a campaign ----------
// /campaign role add gives a brand role to every Skinfluence member enrolled in a Growi campaign (from the synced
// Growi roster) and/or listed in an uploaded CSV. With keep_synced on, the hourly sync keeps giving the role to
// enrolled creators who join or get matched later. Roles are only ever added here, never removed.
export const CR_ACTIVE = ['active', 'paused'];
export const crNorm = (s) => String(s || '').trim().toLowerCase()
  .replace(/^https?:\/\/(www\.)?tiktok\.com\//, '').replace(/^@/, '').split(/[/?\s]/)[0] || null;
export const crCell = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));

export function crRoleProblem(guild, role) {
  if (!role || role.id === guild.id) return 'Pick a brand role (not @everyone).';
  if (role.managed) return `${role} belongs to an app, so I can't hand it out.`;
  if (config.staffRoleId && role.id === config.staffRoleId) return `${role} is the team role. I only hand out brand roles.`;
  if (role.permissions.any([P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.BanMembers, P.KickMembers])) {
    return `${role} has team-level permissions, so I won't mass-assign it. Brand roles only 💅`;
  }
  if (!role.editable) return `${role} sits above my role. Drag Miss Glow's role above it in Server Settings → Roles, then run it again.`;
  return null;
}

// Every current member and the ways we can recognise her: Growi user id, TikTok handles, Discord username
export async function crMemberIndex(guild) {
  const [{ data: mm, error }, members] = await Promise.all([supabase.rpc('member_match'), guild.members.fetch()]);
  if (error) throw new Error(error.message);
  const byHandle = new Map();
  const byUser = new Map();
  const byDiscord = new Map();
  for (const m of members.values()) if (!m.user.bot) byDiscord.set(m.user.username.toLowerCase(), m.id);
  for (const r of mm || []) {
    if (!members.has(r.discord_id)) continue;
    if (r.user_id) byUser.set(String(r.user_id), r.discord_id);
    for (const h of r.handles || []) if (h) byHandle.set(String(h).toLowerCase(), r.discord_id);
  }
  return { members, byHandle, byUser, byDiscord };
}
export const crMatchCreator = (c, idx) =>
  idx.byUser.get(String(c.user_id)) || (c.tiktok_handle && idx.byHandle.get(c.tiktok_handle)) || (c.discord_handle && idx.byDiscord.get(c.discord_handle)) || null;

// Creators currently enrolled in a campaign, from the Growi roster Miss Glow syncs every 3 hours
export async function crCampaignCreators(campaignId) {
  const id = Number(campaignId);
  const { data, error } = await supabase.from('growi_creators')
    .select('user_id, name, email, tiktok_handle, discord_handle, campaigns').contains('campaigns', JSON.stringify([{ campaign_id: id }]));
  if (error) throw new Error(error.message);
  return (data || []).filter((c) => (c.campaigns || []).some((x) => Number(x.campaign_id) === id && CR_ACTIVE.includes(x.enrollment_status)));
}

export function crParseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const delim = [',', '\t', ';'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

// Pull TikTok handle / email / Discord username / name out of each CSV row. Works with Growi exports and
// hand-made lists: headers are matched loosely, and a list with no headers is read cell by cell.
export function crCsvPeople(rows) {
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (test) => head.findIndex(test);
  const iEmail = col((h) => h.includes('email'));
  const iDiscord = col((h) => h.includes('discord'));
  const iTiktok = col((h) => h.includes('tiktok') && !h.includes('shop name') && !h.includes('id'));
  const iHandle = iTiktok >= 0 ? iTiktok : col((h) => (h.includes('handle') || h.includes('username')) && !h.includes('discord') && !h.includes('instagram'));
  const iName = col((h) => h.includes('name') && !h.includes('user') && !h.includes('campaign') && !h.includes('shop'));
  if (iEmail < 0 && iDiscord < 0 && iHandle < 0) {
    return rows.flatMap((r) => r.map((c) => c.trim()).filter(Boolean).map((c) => (c.includes('@') && c.includes('.') && !c.includes('tiktok.com')
      ? { email: c.toLowerCase(), label: c } : { tiktok: crNorm(c), discord: crNorm(c), label: c })));
  }
  return rows.slice(1).map((r) => {
    const get = (i) => (i >= 0 ? String(r[i] || '').trim() : '');
    const p = { tiktok: crNorm(get(iHandle)), email: get(iEmail).toLowerCase() || null, discord: crNorm(get(iDiscord)), name: get(iName) || null };
    p.label = p.tiktok ? `@${p.tiktok}` : p.email || p.discord || p.name || r.join(' ').slice(0, 60);
    return p;
  }).filter((p) => p.tiktok || p.email || p.discord);
}

export async function crMatchCsv(people, idx) {
  const emails = [...new Set(people.map((p) => p.email).filter(Boolean))];
  const byEmail = new Map();
  for (let i = 0; i < emails.length; i += 200) {
    const { data, error } = await supabase.from('growi_creators').select('user_id, email, tiktok_handle, discord_handle').in('email', emails.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const c of data || []) byEmail.set(c.email, c);
  }
  const matched = new Set();
  const missing = [];
  for (const p of people) {
    const g = p.email && byEmail.get(p.email);
    const id = (p.tiktok && idx.byHandle.get(p.tiktok)) || (g && crMatchCreator(g, idx)) || (p.discord && idx.byDiscord.get(p.discord)) || null;
    if (id) matched.add(id); else missing.push(p);
  }
  return { matched, missing };
}

export async function crApply(guild, role, ids) {
  let added = 0;
  let already = 0;
  let failed = 0;
  for (const id of ids) {
    const m = guild.members.cache.get(id);
    if (!m || m.user.bot) continue;
    if (m.roles.cache.has(role.id)) { already += 1; continue; }
    try {
      await m.roles.add(role, 'Campaign role (Miss Glow)');
      added += 1;
    } catch (err) {
      failed += 1;
      console.error('[campaign-role] add failed', id, err.message);
    }
  }
  return { added, already, failed };
}

export async function cmdCampaign(interaction) {
  if (!requireStaff(interaction)) return;
  const sub = interaction.options.getSubcommand();
  if (sub === 'list') return crList(interaction);
  if (sub === 'stop') return crStop(interaction);
  return crAdd(interaction);
}

export async function crAdd(interaction) {
  const o = interaction.options;
  const role = o.getRole('role', true);
  const campaignId = o.getString('campaign');
  const file = o.getAttachment('file');
  const keepSynced = o.getBoolean('keep_synced') ?? true;
  if (!campaignId && !file) {
    return interaction.reply({ content: 'Pick a `campaign` (I find the creators myself), upload a creator list `file`, or both 💕', flags: EPHEMERAL });
  }
  const problem = crRoleProblem(interaction.guild, interaction.guild.roles.cache.get(role.id) || role);
  if (problem) return interaction.reply({ content: problem, flags: EPHEMERAL });
  if (file && (file.size > 5 * 1024 * 1024 || /\.(xlsx|xls|numbers)$/i.test(file.name))) {
    return interaction.reply({ content: 'Send the list as a **.csv** under 5 MB. In Growi, export as CSV (or in Sheets: File → Download → CSV).', flags: EPHEMERAL });
  }
  await interaction.deferReply({ flags: EPHEMERAL });

  let campaign = null;
  if (campaignId) {
    const { data } = await supabase.from('growi_campaigns').select('id, name, brand').eq('id', Number(campaignId)).maybeSingle();
    campaign = data ? { ...data, name: String(data.name).trim() } : null;
    if (!campaign) return interaction.editReply("I couldn't find that campaign. Pick one from the list as you type (campaigns sync from Growi every 6 hours).");
  }
  const idx = await crMemberIndex(interaction.guild);
  const target = new Set();
  const missing = [];
  let enrolled = 0;
  let csvRows = 0;
  if (campaign) {
    const creators = await crCampaignCreators(campaign.id);
    enrolled = creators.length;
    for (const c of creators) {
      const id = crMatchCreator(c, idx);
      if (id) target.add(id);
      else missing.push({ label: c.tiktok_handle ? `@${c.tiktok_handle}` : c.email || c.name, tiktok: c.tiktok_handle, email: c.email, name: c.name });
    }
  }
  if (file) {
    const res = await fetch(file.url);
    if (!res.ok) return interaction.editReply("I couldn't open that file. Try uploading it again 🙈");
    const people = crCsvPeople(crParseCsv(await res.text()));
    csvRows = people.length;
    if (!people.length && !campaign) return interaction.editReply("I couldn't find any TikTok handles, emails or Discord usernames in that file. Make sure it has a header row like `TikTok Handle` or `Email`.");
    const r = await crMatchCsv(people, idx);
    for (const id of r.matched) target.add(id);
    const seen = new Set(missing.map((m) => m.tiktok || m.email));
    for (const p of r.missing) if (!seen.has(p.tiktok || p.email)) missing.push(p);
  }

  const done = await crApply(interaction.guild, role, target);
  let synced = false;
  if (campaign && keepSynced) {
    const { error } = await supabase.from('campaign_role_links').upsert({
      campaign_id: campaign.id, campaign_name: campaign.name, brand: campaign.brand, role_id: role.id,
      created_by: interaction.user.id, active: true, last_run_at: new Date().toISOString(), last_added: done.added,
    }, { onConflict: 'campaign_id,role_id' });
    if (error) console.error('[campaign-role] link save failed', error.message);
    else synced = true;
  }

  const lines = [
    `**${done.added}** creator${done.added === 1 ? '' : 's'} just got ${role} ✨`,
    done.already ? `${done.already} already had it` : null,
    done.failed ? `⚠️ ${done.failed} failed (check my role is above ${role})` : null,
    campaign ? `📋 ${enrolled} enrolled in **${campaign.name}** on Growi` : null,
    file ? `📄 ${csvRows} creator${csvRows === 1 ? '' : 's'} read from ${file.name}` : null,
    missing.length ? `🔎 ${missing.length} not found in Skinfluence. They're in the attached CSV, so you can invite them or check their handle.` : null,
    synced ? `🔁 Synced: anyone else who enrolls in this campaign or joins Skinfluence later gets ${role} automatically (checked hourly). Stop with \`/campaign role stop\`.` : null,
  ].filter(Boolean);
  const embed = new EmbedBuilder().setColor(config.colors.mauve).setTitle('Campaign role sent 🎀').setDescription(lines.join('\n'));
  const files = [];
  if (missing.length) {
    const csv = ['tiktok_handle,email,name', ...missing.map((m) => [m.tiktok || '', m.email || '', m.name || ''].map(crCell).join(','))].join('\n');
    files.push({ attachment: Buffer.from(csv, 'utf8'), name: `not-in-skinfluence-${(campaign?.name || role.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)}.csv` });
  }
  await interaction.editReply({ embeds: [embed], files });
  await log(interaction.guild, {
    content: `🎀 ${interaction.user} gave ${role} to ${done.added} creator${done.added === 1 ? '' : 's'}${campaign ? ` on **${campaign.name}**` : ''}${file ? ` from ${file.name}` : ''}${synced ? ' (synced hourly)' : ''}`,
    allowedMentions: { parse: [] },
  });
}

export async function crList(interaction) {
  const { data } = await supabase.from('campaign_role_links').select('*').eq('active', true).order('created_at', { ascending: false });
  if (!data?.length) return interaction.reply({ content: 'No campaigns are synced right now. Start one with `/campaign role add`.', flags: EPHEMERAL });
  const desc = data.slice(0, 30).map((l) => `<@&${l.role_id}> ← **${l.campaign_name}**${l.brand ? ` (${l.brand})` : ''}${l.last_run_at ? ` · checked <t:${Math.floor(Date.parse(l.last_run_at) / 1000)}:R>` : ''}`).join('\n');
  const embed = new EmbedBuilder().setColor(config.colors.mauve).setTitle('Synced campaign roles 🔁').setDescription(desc);
  return interaction.reply({ embeds: [embed], flags: EPHEMERAL, allowedMentions: { parse: [] } });
}

export async function crStop(interaction) {
  const id = Number(interaction.options.getString('link', true));
  const { data } = await supabase.from('campaign_role_links').update({ active: false }).eq('id', id).select('role_id, campaign_name').maybeSingle();
  if (!data) return interaction.reply({ content: "I couldn't find that sync. Pick it from the list as you type.", flags: EPHEMERAL });
  return interaction.reply({ content: `Stopped syncing <@&${data.role_id}> for **${data.campaign_name}**. Nobody loses the role, I just stop adding new people.`, flags: EPHEMERAL, allowedMentions: { parse: [] } });
}

export async function campaignAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  const q = String(focused.value || '').trim();
  if (focused.name === 'link') {
    const { data } = await supabase.from('campaign_role_links').select('id, campaign_name, role_id').eq('active', true).order('created_at', { ascending: false }).limit(25);
    const roles = interaction.guild.roles.cache;
    return interaction.respond((data || [])
      .filter((l) => !q || l.campaign_name.toLowerCase().includes(q.toLowerCase()))
      .map((l) => ({ name: `${l.campaign_name} → @${roles.get(l.role_id)?.name || 'deleted role'}`.slice(0, 100), value: String(l.id) })));
  }
  let req = supabase.from('growi_campaigns').select('id, name, brand, status').order('id', { ascending: false }).limit(25);
  if (q) req = req.or(`name.ilike.%${q.replace(/[%,()]/g, '')}%,brand.ilike.%${q.replace(/[%,()]/g, '')}%`);
  else req = req.eq('status', 'active');
  const { data } = await req;
  return interaction.respond((data || []).map((c) => ({
    name: `${c.name.trim()}${c.brand ? ` · ${c.brand}` : ''}${c.status !== 'active' ? ` (${c.status})` : ''}`.slice(0, 100), value: String(c.id),
  })));
}

// Hourly: give synced campaign roles to enrolled creators who joined or got matched since the last run
export async function syncCampaignRoles(guild) {
  const { data: links, error } = await supabase.from('campaign_role_links').select('*').eq('active', true);
  if (error) throw new Error(error.message);
  if (!links?.length) return 'no synced campaigns';
  const idx = await crMemberIndex(guild);
  let total = 0;
  for (const link of links) {
    const role = guild.roles.cache.get(link.role_id);
    if (!role || crRoleProblem(guild, role)) continue;
    const ids = (await crCampaignCreators(link.campaign_id)).map((c) => crMatchCreator(c, idx)).filter(Boolean);
    const r = await crApply(guild, role, ids);
    total += r.added;
    await supabase.from('campaign_role_links').update({ last_run_at: new Date().toISOString(), last_added: r.added }).eq('id', link.id);
    if (r.added) await log(guild, { content: `🔁 Campaign sync: ${r.added} more creator${r.added === 1 ? '' : 's'} got ${role} for **${link.campaign_name}**`, allowedMentions: { parse: [] } });
  }
  return `${total} role${total === 1 ? '' : 's'} added across ${links.length} synced campaign${links.length === 1 ? '' : 's'}`;
}
