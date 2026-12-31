// Priority creators: when someone verifies with $30K+ GMV, tag the community head in #priority-creators.
import { EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { config, env } from './core/config.js';
import { setSync, supabase } from './core/db.js';
import { logError } from './core/discord.js';
import { money } from './core/format.js';
import { getAccounts } from './creators/accounts.js';
import { growiGmvFor } from './fastmoss/gmv.js';

export const PRIORITY_GMV = 30000;
const CHANNEL_ID = env.PRIORITY_CHANNEL_ID || '1588318742998417538'; // #priority-creators
const COMMUNITY_HEAD_ID = env.COMMUNITY_HEAD_ID || '1257438492863107136'; // Ashley, @electricowl23
const KEY = 'priority_pending:';
const GIVE_UP_AFTER = 7 * 24 * 3600 * 1000;

// Each new verification is saved as pending until its GMV is known, so a restart or a FastMoss outage
// only delays the alert. The pending row is removed once decided, which also keeps it to one alert each.
export async function markPriorityPending(discordId) {
  if (supabase) await setSync(KEY + discordId, { since: new Date().toISOString() });
}

const checking = new Set();
export async function checkPriority(guild, discordId) {
  if (!supabase || checking.has(discordId)) return;
  checking.add(discordId);
  try {
    const { data: pending, error } = await supabase.from('sync_state').select('value').eq('key', KEY + discordId).maybeSingle();
    if (error) throw error;
    if (!pending) return;
    const { data: creator, error: creatorErr } = await supabase.from('creators').select('*').eq('discord_id', discordId).maybeSingle();
    if (creatorErr) throw creatorErr;
    const accounts = await getAccounts(discordId);

    const known = accounts.filter((a) => a.gmv_28d_fastmoss != null);
    let gmv = known.reduce((sum, a) => sum + Number(a.gmv_28d_fastmoss), 0);
    let source = 'FastMoss, last 28 days';
    const waiting = accounts.some((a) => a.fm_status == null || a.fm_status === 'error');
    if (!known.length && !waiting && accounts.length) { // FastMoss doesn't track her: fall back to Growi
      const growi = await growiGmvFor(accounts.map((a) => a.tiktok_handle), creator?.discord_username);
      gmv = Number(growi?.gmv_30d) || 0;
      source = 'Growi estimate, last 30 days';
    }

    if (creator && gmv >= PRIORITY_GMV) await sendAlert(guild, creator, accounts, gmv, source);
    else if (waiting && Date.now() - Date.parse(pending.value.since) < GIVE_UP_AFTER) return;
    const { error: doneErr } = await supabase.from('sync_state').delete().eq('key', KEY + discordId);
    if (doneErr) throw doneErr;
  } catch (err) {
    logError('priority-alert', err, { user: discordId });
  } finally {
    checking.delete(discordId);
  }
}

// Runs after each FastMoss recheck
export async function checkPendingPriority(guild) {
  if (!supabase) return;
  const { data, error } = await supabase.from('sync_state').select('key').like('key', `${KEY}%`);
  if (error) throw error;
  for (const { key } of data || []) await checkPriority(guild, key.slice(KEY.length));
}

async function sendAlert(guild, creator, accounts, gmv, source) {
  const channel = await guild.channels.fetch(CHANNEL_ID);
  // Phone numbers only go in if regular members can't open the channel
  const open = [guild.id, config.verifiedRoleId].some((id) => channel.permissionsFor(id)?.has(P.ViewChannel) ?? true);
  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle('New priority creator ⭐')
    .setDescription('Reach out directly for priority onboarding and matchmaking.')
    .addFields(
      { name: 'Name', value: creator.full_name || 'Not given', inline: true },
      { name: 'Discord', value: `<@${creator.discord_id}> (${creator.discord_username})`, inline: true },
      { name: 'GMV', value: `**${money(Math.round(gmv))}**\n${source}`, inline: true },
      { name: accounts.length > 1 ? 'TikTok accounts' : 'TikTok', value: accounts.map((a) => `[@${a.tiktok_handle}](https://www.tiktok.com/@${a.tiktok_handle})${accounts.length > 1 && a.gmv_28d_fastmoss != null ? ` ${money(Math.round(a.gmv_28d_fastmoss))}` : ''}`).join('\n').slice(0, 1024), inline: true },
      ...(open ? [] : [{ name: 'Phone', value: creator.contact_value || 'Not given', inline: true }]),
    )
    .setTimestamp();
  await channel.send({
    content: `<@${COMMUNITY_HEAD_ID}> a $30K+ creator just verified: <@${creator.discord_id}>`,
    embeds: [embed],
    allowedMentions: { users: [COMMUNITY_HEAD_ID] },
  });
  console.log(`[priority] alert sent for ${creator.discord_id}`);
}

// At startup: tell staff if Miss Glow can't post in the channel, instead of finding out on the first big creator
export async function checkPriorityChannel(guild) {
  const channel = await guild.channels.fetch(CHANNEL_ID);
  const can = channel.permissionsFor(guild.members.me ?? await guild.members.fetchMe());
  const lacking = Object.entries({ 'View Channel': P.ViewChannel, 'Send Messages': P.SendMessages, 'Embed Links': P.EmbedLinks })
    .filter(([, bit]) => !can?.has(bit)).map(([name]) => name);
  if (lacking.length) throw new Error(`Miss Glow can't post in #${channel.name}. Missing: ${lacking.join(', ')}`);
  const headSees = channel.permissionsFor(await guild.members.fetch(COMMUNITY_HEAD_ID))?.has(P.ViewChannel);
  if (!headSees) throw new Error(`The community head can't see #${channel.name}, so she won't get the tag`);
  const open = [guild.id, config.verifiedRoleId].some((id) => channel.permissionsFor(id)?.has(P.ViewChannel) ?? true);
  console.log(`[priority] ready in #${channel.name} (${open ? 'members can see it, phone numbers left out' : 'staff only'})`);
}
