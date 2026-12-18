// Miss Glow: Skinfluence Discord bot. Deployed by Railway from GitHub (devangockenbach-del/Miss-Glow).
// Entry point: Discord event wiring and login. Features live in the files imported below.
import { Events, PermissionFlagsBits as P, REST, Routes } from 'discord.js';
import { campaignAutocomplete, cmdCampaign } from './campaignRoles.js';
import { commands } from './commands.js';
import { EPHEMERAL, OOPS, config, env } from './core/config.js';
import { client, logError } from './core/discord.js';
import { HOUR } from './core/format.js';
import { cmdAccounts, handleAutocomplete } from './creators/accounts.js';
import { cmdCreator, cmdExport, refreshCreatorCard } from './creators/card.js';
import { cmdBrandDeal, cmdCloseDeal, dealApplyButton, dealAutocomplete, handleDecision, submitBrandDeal } from './deals.js';
import { cmdDrop, reactToReceipt, runDrops } from './drops.js';
import { cmdEmbed, cmdEmbedEdit, field, submitEmbedCreate, submitEmbedEdit } from './embeds.js';
import { fmConnect } from './fastmoss/client.js';
import { cmdGmvStats, cmdTopBrands, cmdTopVideos, runDataCommand } from './fastmoss/commands.js';
import { fmRecheckTick } from './fastmoss/gmv.js';
import { cmdFirstGlow, glowSeat, glowSkip, glowTick, glowTicketAutoReply } from './firstGlow.js';
import { announceJoin, cmdJoins } from './joins.js';
import { runNudges } from './nudges.js';
import { cmdPurge, purgeAutocomplete, purgeButton } from './purge.js';
import { cacheInvites, cmdInvite, cmdInviteLeaderboard, inviteUses, markReferralLeft, trackReferral } from './referrals.js';
import { memberJoined, memberLeft, startCommunitySync } from './sync.js';
import { claimTicket, closeTicketButton, closeTicketFlow, cmdTicket, cmdTicketPanel, panelAutocomplete, submitTicketAnswers, submitTicketSetup, ticketOpenButton } from './tickets.js';
import { buildStartHereMessage, closeTicket, cmdUnverified, handleModal, refreshStartHerePanel, sendWelcomeDM, startVerification, verifyUpkeep } from './verify.js';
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
    setTimeout(() => fmRecheckTick(), 90 * 1000);
    setInterval(() => fmRecheckTick(), 5 * 60 * 1000);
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

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName === 'purge') return purgeAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    if (interaction.commandName === 'export') return dealAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    if (interaction.commandName === 'campaign') return campaignAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    if (interaction.commandName === 'ticket-panel') return panelAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
    return handleAutocomplete(interaction).catch((e) => console.error('[autocomplete]', e.message));
  }
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'setup-start-here') {
      if (!interaction.memberPermissions.has(P.Administrator)) {
        return interaction.reply({ content: 'Admins only.', flags: EPHEMERAL });
      }
      await interaction.channel.send(buildStartHereMessage());
      return interaction.reply({ content: 'Start-here panel posted ✨', flags: EPHEMERAL });
    }
    if (interaction.isUserContextMenuCommand() && interaction.commandName === 'Creator card') {
      return await cmdCreator(interaction, interaction.targetUser.id);
    }
    if (interaction.isButton() && interaction.customId.startsWith('purge:')) {
      const [, action, key] = interaction.customId.split(':');
      return await purgeButton(interaction, action, key);
    }
    if (interaction.isButton() && interaction.customId.startsWith('crt:refresh:')) {
      return await refreshCreatorCard(interaction, interaction.customId.split(':')[2]);
    }
    if (interaction.isButton() && interaction.customId.startsWith('glow:')) {
      const action = interaction.customId.split(':')[1];
      if (action === 'seat') return await glowSeat(interaction);
      if (action === 'skip') return await glowSkip(interaction);
    }
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'firstglow') return await cmdFirstGlow(interaction);
      if (interaction.commandName === 'campaign') return await cmdCampaign(interaction);
      if (interaction.commandName === 'creator') return await cmdCreator(interaction, interaction.options.getUser('user').id);
      if (interaction.commandName === 'export') return await cmdExport(interaction);
      if (interaction.commandName === 'drop') return await cmdDrop(interaction);
      if (interaction.commandName === 'invite') return await cmdInvite(interaction);
      if (interaction.commandName === 'inviteleaderboard') return await cmdInviteLeaderboard(interaction);
      if (interaction.commandName === 'purge') return await cmdPurge(interaction);
      if (interaction.commandName === 'joins') return await cmdJoins(interaction);
      if (interaction.commandName === 'unverified') return await cmdUnverified(interaction);
      if (interaction.commandName === 'gmv-stats') return await runDataCommand(interaction, cmdGmvStats);
      if (interaction.commandName === 'topvideos') return await runDataCommand(interaction, cmdTopVideos);
      if (interaction.commandName === 'topbrands') return await runDataCommand(interaction, cmdTopBrands);
      if (interaction.commandName === 'accounts') return await cmdAccounts(interaction);
      if (interaction.commandName === 'ticket-panel') return await cmdTicketPanel(interaction);
      if (interaction.commandName === 'ticket') return await cmdTicket(interaction);
      if (interaction.commandName === 'embed') return await cmdEmbed(interaction);
      if (interaction.commandName === 'embed-edit') return await cmdEmbedEdit(interaction);
      if (interaction.commandName === 'brand-deal') return await cmdBrandDeal(interaction);
      if (interaction.commandName === 'close-deal') return await cmdCloseDeal(interaction);
    }
    if (interaction.isButton() && interaction.customId.startsWith('tkt:')) {
      const [, action, id] = interaction.customId.split(':');
      if (action === 'open') return await ticketOpenButton(interaction, id);
      if (action === 'claim') return await claimTicket(interaction);
      if (action === 'close') return await closeTicketButton(interaction);
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith('tkt:')) {
      const [, action, id] = interaction.customId.split(':');
      if (action === 'setup') return await submitTicketSetup(interaction, id);
      if (action === 'answers') return await submitTicketAnswers(interaction, id);
      if (action === 'closemodal') return await closeTicketFlow(interaction, field(interaction, 'reason'));
    }
    if (interaction.isButton() && interaction.customId.startsWith('dapp:')) {
      const [, action, appId] = interaction.customId.split(':');
      return await handleDecision(interaction, action, appId);
    }
    if (interaction.isButton() && interaction.customId.startsWith('deal:apply:')) {
      return await dealApplyButton(interaction, interaction.customId.split(':')[2]);
    }
    if (interaction.isModalSubmit()) {
      const parts = interaction.customId.split(':');
      if (parts[0] === 'embed' && parts[1] === 'create') return await submitEmbedCreate(interaction, parts[2]);
      if (parts[0] === 'embed' && parts[1] === 'edit') return await submitEmbedEdit(interaction, parts[2], parts[3]);
      if (parts[0] === 'deal' && parts[1] === 'create') return await submitBrandDeal(interaction, parts[2]);
    }
    if (interaction.isButton()) {
      const [ns, action] = interaction.customId.split(':');
      if (ns !== 'verify') return;
      if (action === 'close') return await closeTicket(interaction);
      return await startVerification(interaction); // start, plus form/chat buttons left in old channels
    }
    if (interaction.isModalSubmit()) return await handleModal(interaction);
  } catch (err) {
    logError('interaction', err, { what: interaction.commandName || interaction.customId, user: interaction.user?.id });
    const msg = { content: OOPS, flags: EPHEMERAL };
    if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
    else await interaction.reply(msg).catch(() => {});
  }
});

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
