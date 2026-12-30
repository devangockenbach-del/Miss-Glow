// Checks every command, button, form and autocomplete reaches the handler the old if-chain used.
import { beforeAll, describe, expect, mock, test } from 'bun:test';

const calls = [];
let throwFrom = null;
const spy = (name) => (...args) => {
  calls.push([name, ...args.slice(1)]);
  if (throwFrom === name) throw new Error('boom');
  return Promise.resolve();
};
const fakeModule = (names) => Object.fromEntries(names.map((n) => [n, spy(n)]));
const R = (p) => new URL(`../src/${p}`, import.meta.url).href;

beforeAll(async () => {
  mock.module(R('campaignRoles.js'), () => fakeModule(['campaignAutocomplete', 'cmdCampaign']));
  mock.module(R('core/config.js'), () => ({ EPHEMERAL: 64, OOPS: 'oops' }));
  mock.module(R('core/discord.js'), () => ({ logError: (...a) => calls.push(['logError', a[0]]) }));
  mock.module(R('creators/accounts.js'), () => fakeModule(['cmdAccounts', 'handleAutocomplete']));
  mock.module(R('creators/card.js'), () => fakeModule(['cmdCreator', 'cmdExport', 'refreshCreatorCard']));
  mock.module(R('deals.js'), () => fakeModule(['cmdAppStats', 'cmdBrandDeal', 'cmdCloseDeal', 'dealApplyButton', 'dealAutocomplete', 'endDateAutocomplete', 'handleDecision', 'submitBrandDeal']));
  mock.module(R('drops.js'), () => fakeModule(['cmdDrop']));
  mock.module(R('embeds.js'), () => ({ ...fakeModule(['cmdEmbed', 'cmdEmbedEdit', 'submitEmbedCreate', 'submitEmbedEdit']), field: (_i, k) => `field:${k}` }));
  mock.module(R('fastmoss/commands.js'), () => ({
    cmdGmvStats: 'cmdGmvStats', cmdTopBrands: 'cmdTopBrands', cmdTopVideos: 'cmdTopVideos',
    runDataCommand: (_i, fn) => { calls.push(['runDataCommand', fn]); return Promise.resolve(); },
  }));
  mock.module(R('firstGlow.js'), () => fakeModule(['cmdFirstGlow', 'glowSeat', 'glowSkip']));
  mock.module(R('joins.js'), () => fakeModule(['cmdJoins']));
  mock.module(R('purge.js'), () => fakeModule(['cmdPurge', 'purgeAutocomplete', 'purgeButton']));
  mock.module(R('referrals.js'), () => fakeModule(['cmdInvite', 'cmdInviteLeaderboard']));
  mock.module(R('tickets.js'), () => fakeModule(['claimTicket', 'closeTicketButton', 'closeTicketFlow', 'cmdTicket', 'cmdTicketPanel', 'panelAutocomplete', 'submitTicketAnswers', 'submitTicketSetup', 'ticketOpenButton']));
  mock.module(R('verify.js'), () => fakeModule(['closeTicket', 'cmdSetupStartHere', 'cmdUnverified', 'handleModal', 'startVerification']));
});

const base = { isAutocomplete: () => false, isChatInputCommand: () => false, isUserContextMenuCommand: () => false, isButton: () => false, isModalSubmit: () => false };
const slash = (commandName) => ({ ...base, commandName, isChatInputCommand: () => true, options: { getUser: () => ({ id: 'U1' }) } });
const auto = (commandName) => ({ ...base, commandName, isAutocomplete: () => true });
const button = (customId) => ({ ...base, customId, isButton: () => true });
const modal = (customId) => ({ ...base, customId, isModalSubmit: () => true });
const menu = (commandName) => ({ ...base, commandName, isUserContextMenuCommand: () => true, targetUser: { id: 'T1' } });

async function route(i) {
  const { handleInteraction } = await import('../src/router.js');
  calls.length = 0;
  await handleInteraction(i);
  return calls.map(([name, ...args]) => [name, ...args]);
}

// [interaction, expected calls] from the old if-chain
const cases = [
  [slash('setup-start-here'), [['cmdSetupStartHere']]],
  [slash('firstglow'), [['cmdFirstGlow']]],
  [slash('campaign'), [['cmdCampaign']]],
  [slash('creator'), [['cmdCreator', 'U1']]],
  [slash('export'), [['cmdExport']]],
  [slash('drop'), [['cmdDrop']]],
  [slash('invite'), [['cmdInvite']]],
  [slash('inviteleaderboard'), [['cmdInviteLeaderboard']]],
  [slash('purge'), [['cmdPurge']]],
  [slash('joins'), [['cmdJoins']]],
  [slash('unverified'), [['cmdUnverified']]],
  [slash('gmv-stats'), [['runDataCommand', 'cmdGmvStats']]],
  [slash('topvideos'), [['runDataCommand', 'cmdTopVideos']]],
  [slash('topbrands'), [['runDataCommand', 'cmdTopBrands']]],
  [slash('accounts'), [['cmdAccounts']]],
  [slash('ticket-panel'), [['cmdTicketPanel']]],
  [slash('ticket'), [['cmdTicket']]],
  [slash('embed'), [['cmdEmbed']]],
  [slash('embed-edit'), [['cmdEmbedEdit']]],
  [slash('brand-deal'), [['cmdBrandDeal']]],
  [slash('close-deal'), [['cmdCloseDeal']]],
  [slash('app-stats'), [['cmdAppStats']]],
  [slash('not-a-command'), []],
  [menu('Creator card'), [['cmdCreator', 'T1']]],
  [auto('purge'), [['purgeAutocomplete']]],
  [auto('export'), [['dealAutocomplete']]],
  [auto('brand-deal'), [['endDateAutocomplete']]],
  [auto('close-deal'), [['endDateAutocomplete']]],
  [auto('campaign'), [['campaignAutocomplete']]],
  [auto('ticket-panel'), [['panelAutocomplete']]],
  [auto('accounts'), [['handleAutocomplete']]],
  [auto('gmv-stats'), [['handleAutocomplete']]],
  [button('purge:confirm:k1'), [['purgeButton', 'confirm', 'k1']]],
  [button('purge:cancel:k1'), [['purgeButton', 'cancel', 'k1']]],
  [button('crt:refresh:U9'), [['refreshCreatorCard', 'U9']]],
  [button('glow:seat'), [['glowSeat']]],
  [button('glow:skip'), [['glowSkip']]],
  [button('glow:other'), []],
  [button('tkt:open:5'), [['ticketOpenButton', '5']]],
  [button('tkt:claim'), [['claimTicket']]],
  [button('tkt:close'), [['closeTicketButton']]],
  [button('dapp:approve:a1'), [['handleDecision', 'approve', 'a1']]],
  [button('dapp:floater:a1'), [['handleDecision', 'floater', 'a1']]],
  [button('dapp:pass:a1'), [['handleDecision', 'pass', 'a1']]],
  [button('deal:apply:d1'), [['dealApplyButton', 'd1']]],
  [button('verify:start'), [['startVerification']]],
  [button('verify:form'), [['startVerification']]],
  [button('verify:chat'), [['startVerification']]],
  [button('verify:close'), [['closeTicket']]],
  [button('unknown:x'), []],
  [modal('tkt:setup:5'), [['submitTicketSetup', '5']]],
  [modal('tkt:answers:5'), [['submitTicketAnswers', '5']]],
  [modal('tkt:closemodal'), [['closeTicketFlow', 'field:reason']]],
  [modal('embed:create:c1'), [['submitEmbedCreate', 'c1']]],
  [modal('embed:edit:c1:m1'), [['submitEmbedEdit', 'c1', 'm1']]],
  [modal('deal:create:x1'), [['submitBrandDeal', 'x1']]],
  [modal('verify:modal'), [['handleModal']]],
];

describe('router', () => {
  for (const [i, expected] of cases) {
    test(`${i.commandName || i.customId}`, async () => {
      expect(await route(i)).toEqual(expected);
    });
  }
  test('handler errors are logged and answered', async () => {
    const { handleInteraction } = await import('../src/router.js');
    const replies = [];
    const i = { ...slash('drop'), reply: (m) => { replies.push(m); return Promise.resolve(); } };
    throwFrom = 'cmdDrop';
    calls.length = 0;
    await handleInteraction(i);
    throwFrom = null;
    expect(calls.some((c) => c[0] === 'logError')).toBe(true);
    expect(replies[0]).toEqual({ content: 'oops', flags: 64 });
  });
});
