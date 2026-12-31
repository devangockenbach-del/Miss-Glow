// Miss Glow: Skinfluence Discord bot. Deployed by Railway from GitHub (devangockenbach-del/Miss-Glow).
// Entry point: Discord event wiring and login. Features live in the files imported below.
import { Events, REST, Routes } from 'discord.js';
import { commands } from './commands.js';
import { config, env } from './core/config.js';
import { client, logError } from './core/discord.js';
import { HOUR } from './core/format.js';
import { closeEndedDeals, refreshStaleCards } from './deals.js';
import { reactToReceipt, runDrops } from './drops.js';
import { fmConnect } from './fastmoss/client.js';
import { fmRecheckTick } from './fastmoss/gmv.js';
import { glowTick, glowTicketAutoReply } from './firstGlow.js';
import { announceJoin } from './joins.js';
import { runNudges } from './nudges.js';
import { checkPendingPriority, checkPriorityChannel } from './priority.js';
import { cacheInvites, inviteUses, markReferralLeft, trackReferral } from './referrals.js';
import { handleInteraction } from './router.js';
import { memberJoined, memberLeft, startCommunitySync } from './sync.js';
import { refreshStartHerePanel, sendWelcomeDM, verifyUpkeep } from './verify.js';
import { startWeeklyVirals } from './virals.js';

client.once(Events.ClientReady, async (c) => {
  console.log(`Miss Glow is online as ${c.user.tag}`);
  try {
    await new REST({ version: '10' }).setToken(config.token)
      .put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: commands });
    console.log(`Registered ${commands.length} slash command(s).`);
  } catch (err) {
    console.error('[commands] registration failed', err);
  }
  const guild = await c.guilds.fetch(config.guildId).catch(() => null);
  if (guild) {
    guild.members.fetch().then(() => verifyUpkeep(guild)).catch((e) => logError('verify-upkeep', e));
    setInterval(() => verifyUpkeep(guild).catch((e) => logError('verify-upkeep', e)), 30 * 60 * 1000);
    refreshStartHerePanel(guild).catch((e) => logError('start-here', e));
    setTimeout(() => runNudges(guild), 2 * 60 * 1000);
    setInterval(() => runNudges(guild), HOUR);
    console.log('[nudges] scheduled hourly');
    setTimeout(() => runDrops(guild), 3 * 60 * 1000);
    setInterval(() => runDrops(guild), 20 * 60 * 1000);
    console.log('[drops] scheduled');
    const closeDeals = () => closeEndedDeals(guild).catch((e) => logError('deal-close', e));
    closeDeals();
    setInterval(closeDeals, 60 * 1000);
    console.log('[deal] end dates checked every minute');
    checkPriorityChannel(guild).catch((e) => logError('priority-channel', e));
    startCommunitySync(guild);
    startWeeklyVirals(guild);
    setInterval(() => glowTick(guild), 60 * 1000);
    console.log('[glow] First Glow tick scheduled');
    cacheInvites(guild).then((ok) => console.log(`[invites] ${ok ? `tracking ${inviteUses.size} invites` : 'tracking OFF until Miss Glow has Manage Server'}`));
  }
  if (!env.FASTMOSS_API_KEY) {
    console.warn('[fastmoss] FASTMOSS_API_KEY not set. Data commands will fail until it is added.');
  } else {
    await fmConnect();
    const recheck = () => fmRecheckTick().then(() => guild && checkPendingPriority(guild)).catch((e) => logError('priority-alert', e))
      .then(() => guild && refreshStaleCards(guild)).catch((e) => logError('fastmoss-recheck', e));
    setTimeout(recheck, 90 * 1000);
    setInterval(recheck, 5 * 60 * 1000);
    console.log('[fastmoss] recheck scheduled every 5 min');
  }
});

client.on(Events.GuildMemberAdd, (member) => {
  if (member.guild.id === config.guildId) {
    announceJoin(member).catch((e) => console.error('[joins]', e.message));
    sendWelcomeDM(member);
    trackReferral(member);
    memberJoined(member);
  }
});

client.on(Events.GuildMemberRemove, (member) => {
  if (member.guild.id === config.guildId) markReferralLeft(member).catch(() => {});
  memberLeft(member);
});

client.on(Events.InteractionCreate, handleInteraction);

client.on(Events.MessageCreate, async (message) => {
  try {
    await reactToReceipt(message);
    glowTicketAutoReply(message).catch((e) => console.error('[glow] auto-reply failed', e.message));
  } catch (err) {
    logError('message', err, { channel: message.channel?.id });
  }
});

process.on('unhandledRejection', (err) => logError('unhandled', err));

await client.login(config.token);
