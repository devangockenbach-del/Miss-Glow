// One place that maps every slash command, button, form and autocomplete to its handler.
// Buttons and forms are keyed by the first part of their customId ("tkt:open:12" -> "tkt").
import { campaignAutocomplete, cmdCampaign } from './campaignRoles.js';
import { EPHEMERAL, OOPS } from './core/config.js';
import { logError } from './core/discord.js';
import { cmdAccounts, handleAutocomplete } from './creators/accounts.js';
import { cmdCreator, cmdExport, refreshCreatorCard } from './creators/card.js';
import { cmdAppStats, cmdBrandDeal, cmdCloseDeal, dealApplyButton, dealAutocomplete, endDateAutocomplete, handleDecision, submitBrandDeal } from './deals.js';
import { cmdDrop } from './drops.js';
import { cmdEmbed, cmdEmbedEdit, field, submitEmbedCreate, submitEmbedEdit } from './embeds.js';
import { cmdGmvStats, cmdTopBrands, cmdTopVideos, runDataCommand } from './fastmoss/commands.js';
import { cmdFirstGlow, glowSeat, glowSkip } from './firstGlow.js';
import { cmdJoins } from './joins.js';
import { cmdPurge, purgeAutocomplete, purgeButton } from './purge.js';
import { cmdInvite, cmdInviteLeaderboard } from './referrals.js';
import { claimTicket, closeTicketButton, closeTicketFlow, cmdTicket, cmdTicketPanel, panelAutocomplete, submitTicketAnswers, submitTicketSetup, ticketOpenButton } from './tickets.js';
import { closeTicket, cmdSetupStartHere, cmdUnverified, handleModal, startVerification } from './verify.js';

const slashCommands = {
  'setup-start-here': cmdSetupStartHere,
  firstglow: cmdFirstGlow,
  campaign: cmdCampaign,
  creator: (i) => cmdCreator(i, i.options.getUser('user').id),
  export: cmdExport,
  drop: cmdDrop,
  invite: cmdInvite,
  inviteleaderboard: cmdInviteLeaderboard,
  purge: cmdPurge,
  joins: cmdJoins,
  unverified: cmdUnverified,
  'gmv-stats': (i) => runDataCommand(i, cmdGmvStats),
  topvideos: (i) => runDataCommand(i, cmdTopVideos),
  topbrands: (i) => runDataCommand(i, cmdTopBrands),
  accounts: cmdAccounts,
  'ticket-panel': cmdTicketPanel,
  ticket: cmdTicket,
  embed: cmdEmbed,
  'embed-edit': cmdEmbedEdit,
  'brand-deal': cmdBrandDeal,
  'close-deal': cmdCloseDeal,
  'app-stats': cmdAppStats,
};

const userMenus = {
  'Creator card': (i) => cmdCreator(i, i.targetUser.id),
};

const autocompletes = {
  purge: purgeAutocomplete,
  export: dealAutocomplete,
  'brand-deal': endDateAutocomplete,
  'close-deal': endDateAutocomplete,
  campaign: campaignAutocomplete,
  'ticket-panel': panelAutocomplete,
};

// (interaction, [namespace, action, ...rest])
const buttons = {
  purge: (i, [, action, key]) => purgeButton(i, action, key),
  crt: (i, [, action, userId]) => (action === 'refresh' ? refreshCreatorCard(i, userId) : undefined),
  glow: (i, [, action]) => (action === 'seat' ? glowSeat(i) : action === 'skip' ? glowSkip(i) : undefined),
  tkt: (i, [, action, id]) => (action === 'open' ? ticketOpenButton(i, id) : action === 'claim' ? claimTicket(i) : action === 'close' ? closeTicketButton(i) : undefined),
  dapp: (i, [, action, appId]) => handleDecision(i, action, appId),
  deal: (i, [, action, dealId]) => (action === 'apply' ? dealApplyButton(i, dealId) : undefined),
  verify: (i, [, action]) => (action === 'close' ? closeTicket(i) : startVerification(i)), // start, plus form/chat buttons left in old channels
};

const modals = {
  tkt: (i, [, action, id]) => (action === 'setup' ? submitTicketSetup(i, id) : action === 'answers' ? submitTicketAnswers(i, id) : action === 'closemodal' ? closeTicketFlow(i, field(i, 'reason')) : undefined),
  embed: (i, [, action, a, b]) => (action === 'create' ? submitEmbedCreate(i, a) : action === 'edit' ? submitEmbedEdit(i, a, b) : undefined),
  deal: (i, [, action, id]) => (action === 'create' ? submitBrandDeal(i, id) : undefined),
  verify: (i) => handleModal(i),
};

export async function handleInteraction(interaction) {
  if (interaction.isAutocomplete()) {
    const run = autocompletes[interaction.commandName] || handleAutocomplete;
    return run(interaction).catch((e) => console.error('[autocomplete]', e.message));
  }
  try {
    if (interaction.isChatInputCommand()) return await slashCommands[interaction.commandName]?.(interaction);
    if (interaction.isUserContextMenuCommand()) return await userMenus[interaction.commandName]?.(interaction);
    if (interaction.isButton() || interaction.isModalSubmit()) {
      const parts = interaction.customId.split(':');
      const table = interaction.isButton() ? buttons : modals;
      return await table[parts[0]]?.(interaction, parts);
    }
  } catch (err) {
    logError('interaction', err, { what: interaction.commandName || interaction.customId, user: interaction.user?.id });
    const msg = { content: OOPS, flags: EPHEMERAL };
    if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
    else await interaction.reply(msg).catch(() => {});
  }
}
