import { ChannelType, Client, GatewayIntentBits, PermissionFlagsBits as P, Partials } from 'discord.js';
import { EPHEMERAL, config, env } from './config.js';
import { HOUR } from './format.js';

export const channelUrl = (guildId, channelId) => `https://discord.com/channels/${guildId}/${channelId}`;

export async function log(guild, payload) {
  if (!config.logChannelId) return;
  const channel = guild.channels.cache.get(config.logChannelId);
  if (channel) await channel.send(payload).catch((e) => console.error('[log]', e.message));
}

export function isStaffMember(member) {
  return member.permissions.has(P.Administrator) || (config.staffRoleId && member.roles.cache.has(config.staffRoleId));
}
export function canUseData(member) {
  return isStaffMember(member) || member.roles.cache.has(config.verifiedRoleId);
}
export function requireStaff(interaction) {
  if (isStaffMember(interaction.member)) return true;
  interaction.reply({ content: 'This one is for the Skinfluence team only.', flags: EPHEMERAL }).catch(() => {});
  return false;
}
export function postError(err, channelId) {
  if (err?.code === 50013 || err?.code === 50001) {
    return `I don't have permission to post in <#${channelId}> 🙈 Add Miss Glow to that channel's permissions (View, Send Messages, Embed Links, Attach Files) and try again.`;
  }
  return `Something went wrong posting that: ${err?.message || 'unknown error'}`;
} // #yap (was #girl-talk)

// Tries the env ID, then the known ID, then a name match, so a renamed channel or stale env var doesn't break drops
export function findChannel(guild, envKey, namePart, fallbackId) {
  const byId = (id) => (id ? guild.channels.cache.get(id) || null : null);
  return byId(env[envKey]) || byId(fallbackId)
    || guild.channels.cache.find((c) => c.type === ChannelType.GuildText && c.name.toLowerCase().includes(namePart)) || null;
}

// ---------- Client ----------
export const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel],
});

// ---------- Errors: one line each, staff alerted once per new error type (per 6h) ----------
export const errorSeen = new Map();
export function logError(scope, err, ctx = {}) {
  const code = err?.code ?? err?.status ?? err?.name ?? 'Error';
  const msg = String(err?.message || err || '').split('\n')[0].slice(0, 300);
  const extra = Object.entries(ctx).filter(([, v]) => v != null).map(([k, v]) => `${k}=${v}`).join(' ');
  console.error(`[${scope}] ${code}: ${msg}${extra ? ` (${extra})` : ''}`);
  const sig = `${scope}|${code}|${msg.replace(/\d{6,}/g, '#').slice(0, 120)}`;
  const last = errorSeen.get(sig) || 0;
  if (Date.now() - last < 6 * HOUR) return;
  errorSeen.set(sig, Date.now());
  let guild = null;
  try { guild = client.guilds.cache.get(config.guildId); } catch {}
  if (guild) log(guild, { content: `🚨 **${scope}** error: \`${code}\` ${msg}${extra ? `\n${extra}` : ''}\n(I'll stay quiet about this one for 6 hours.)`.slice(0, 1900) }).catch(() => {});
}
