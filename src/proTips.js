// Daily "Pro tip" posts in #yap: how the server and Miss Glow work.
// Every line has to match what the bot really does. If a command changes, update its tip.
const DEALS = '<#1560461920551837748>';
const SUPPORT = '<#1560443624091684884>';
const VIOLATIONS = '<#1560443670874951731>';
const SAMPLES = '<#1560443780908454001>';
const VIRALS = '<#1579248994713084104>';

// cmd('accounts add') becomes a tappable command, so nobody has to type it
export const PRO_TIPS = [
  { key: 'gmv-stats', title: 'See your GMV without leaving Discord', body: (cmd) => [
    `Tap ${cmd('gmv-stats')} and send it. You'll get your GMV, units sold, average views, engagement and audience for the last 28 days.`,
    "Only you can see the reply, so it's safe to run anywhere in the server 🤍",
  ] },
  { key: 'gmv-share', title: 'Proud of your numbers? Show them off', body: (cmd) => [
    `${cmd('gmv-stats')} is private by default. Set the **share** option to True and your report posts in the channel for everyone to see 💸`,
    'Got more than one TikTok? Use the **account** option to pick which one.',
  ] },
  { key: 'accounts-add', title: 'Connect all of your TikTok accounts', body: (cmd) => [
    `Have a second account? Use ${cmd('accounts add')} with your @handle to put it on your creator profile.`,
    'When you apply for a brand deal, our team sees the accounts you have connected, so make sure the ones that sell are on there 🎀',
  ] },
  { key: 'accounts-main', title: 'Keep your creator profile up to date', body: (cmd) => [
    `${cmd('accounts list')} shows what's connected right now.`,
    `Switched focus to a new account? Set it with ${cmd('accounts main')}. Lost one or stopped using it? Take it off with ${cmd('accounts remove')}.`,
  ] },
  { key: 'deals-apply', title: 'How to apply for a brand deal', body: () => [
    `Open deals are posted in ${DEALS}. Read the details, tap **Apply now**, and you're done. There's no form, since we use the creator profile you already made.`,
    'You can apply to as many deals as you like 💌',
  ] },
  { key: 'deals-approved', title: "How to know if you've been approved", body: () => [
    "I'll DM you. If you're selected, the message says **You got the deal 👑** and lists your next steps, so do those first.",
    "If it's not a match this time, I'll DM you that too. No DM yet means our team is still reviewing 🤍",
  ] },
  { key: 'dms-on', title: "Turn on DMs so you don't miss a yes", body: () => [
    'Brand deal decisions come to you by DM. If your DMs are off, I can\'t reach you.',
    'On your phone: tap your profile picture, open **Settings**, then **Content & Social**, and switch on **Direct messages** for this server 💌',
  ] },
  { key: 'floater', title: 'What it means to be a floater', body: () => [
    'Some creators join a brand deal as a **floater** 🎀 It\'s performance-only: you earn commission on your sales, with no retainer.',
    "You still get free samples and a spot in the brand's coaching chat, and floaters who post consistently are first in line when a retainer spot opens up.",
  ] },
  { key: 'topvideos', title: "See what's selling before you film", body: (cmd) => [
    `Use ${cmd('topvideos')} with a brand name to see its top-selling TikTok Shop videos from the last 7 or 28 days.`,
    'Watch the first three seconds of each one. That\'s where the good hooks are 👀',
  ] },
  { key: 'topbrands', title: 'Find out which brands are hot right now', body: (cmd) => [
    `${cmd('topbrands')} ranks the top-selling beauty brands on TikTok Shop for the last week or month, including how many creators are selling each one.`,
    "It's a quick way to decide which samples to request next 🛍️",
  ] },
  { key: 'daily-limit', title: 'Your data lookups reset every day', body: (cmd, { limit }) => [
    `You get **${limit}** lookups a day across ${cmd('gmv-stats')}, ${cmd('topvideos')} and ${cmd('topbrands')}. Some searches use two.`,
    'The bottom of each report shows how many you have left ✨',
  ] },
  { key: 'virals', title: 'Fresh video inspo every Monday', body: () => [
    `Every Monday morning I post the beauty videos making the most money on TikTok Shop in ${VIRALS}.`,
    'Pick one, study the hook and the format, then film your own version 🎬',
  ] },
  { key: 'invite', title: 'Bring your creator friends', body: (cmd) => [
    `${cmd('invite link')} gives you a personal invite link that never expires. When someone joins with it and gets verified, it counts for you.`,
    `See where you rank with ${cmd('inviteleaderboard')} 👑`,
  ] },
  { key: 'support', title: 'Stuck on something? Open a ticket', body: () => [
    `Head to ${SUPPORT} and tap the button. It opens a private chat with the Glow Team.`,
    'Add screenshots if you have them so we can help faster 💕',
  ] },
  { key: 'violations', title: 'Got a TikTok violation?', body: () => [
    `Open a ticket in ${VIOLATIONS} and our team will help with your appeal.`,
    'Have the video link, a screenshot of the violation and your video transcript ready 🤍',
  ] },
  { key: 'samples', title: "Sample didn't show up?", body: () => [
    `Open a ticket in ${SAMPLES} and tell us which brand it's for and your account handle. The Glow Team will look into it 📦`,
  ] },
  { key: 'first-glow', title: 'New here? Come to The First Glow', body: (cmd) => [
    "It's our live group welcome session with Ashley, covering brand deals, PR packages and creator challenges. Mics and cameras stay off, so you can just listen.",
    `Tap ${cmd('firstglow')} to see when the next one is and save your seat 🎧`,
  ] },
];

// Random, but a tip can't come back until most of the others have had a turn.
export const TIP_MEMORY = PRO_TIPS.length - 4;
export function pickTip(recentKeys, random = Math.random) {
  const recent = new Set(recentKeys.slice(0, TIP_MEMORY));
  const fresh = PRO_TIPS.filter((t) => !recent.has(t.key));
  return fresh[Math.floor(random() * fresh.length)];
}

// Discord turns </name:id> into a button-like mention. Plain text if we can't look the ids up.
export function commandMention(ids) {
  return (name) => (ids?.get(name.split(' ')[0]) ? `</${name}:${ids.get(name.split(' ')[0])}>` : `\`/${name}\``);
}

const dayNumber = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000;
export const daysApart = (a, b) => dayNumber(b) - dayNumber(a); // both YYYY-MM-DD
