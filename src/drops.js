import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { EPHEMERAL, config, env } from './core/config.js';
import { supabase } from './core/db.js';
import { findChannel, logError, requireStaff } from './core/discord.js';
import { money, usd } from './core/format.js';
import { FM_USER_DAILY } from './fastmoss/client.js';
import { TIP_MEMORY, commandMention, daysApart, pickTip } from './proTips.js';

// ---------- Engagement drops in #yap ----------
export const DROP_TZ = env.DROP_TIMEZONE || 'America/New_York';
export const DROP_START_HOUR = Number(env.DROP_START_HOUR || 12); // local time window for posting
export const DROP_END_HOUR = Number(env.DROP_END_HOUR || 19);
export const DROP_EVERY_DAYS = 2; // engagement drops: at most every other day, weekdays only
export const TIP_START_HOUR = 16; // pro tips: every day, 4pm ET or the first quiet moment after
export const TIP_FORCE_HOUR = 19; // by now it posts even if people are chatting
export const MIN = 60 * 1000;

export const FINISH_PROMPTS = [
  "The product I'd sell even if they didn't pay me is ______",
  'The first video that ever made me money was about ______',
  "The brand I'm manifesting a deal with is ______",
  "The skincare step I'll never skip, even at 2am, is ______",
  'The best comment I ever got on a video was ______',
  "The one thing I'd tell myself on day one of TikTok Shop is ______",
  "The product that flopped for me but I still swear by is ______",
  'My go-to hook when I have zero ideas is ______',
];
export const CONFESSIONS = [
  "🚨 Confession time. What's the weirdest reason TikTok ever flagged your video?\nDrop it below so nobody else in here gets hit by the same thing. We protect each other's accounts in this house 🤍",
  "🚨 Confession time. What's the one mistake that cost you a video (or a whole week of sales)?\nShare it so nobody else here repeats it. We protect each other's accounts in this house 🤍",
  "🚨 Confession time. What's a violation you appealed and actually WON?\nShare how you did it. That's useful for everyone in here 🤍",
];
// Policy facts: keep these accurate. Review with the team before adding new ones.
export const TRUE_FALSE = [
  { key: 'acne-claim', q: 'Saying "this cleared my acne" can get your video flagged.',
    a: "**TRUE** ✅ It reads as a health claim. Talk about what you see instead, like \"my skin looks so much clearer\" 💕" },
  { key: 'fda-approved', q: 'Calling a skincare product "FDA approved" is totally fine if the brand says so.',
    a: "**FALSE** 🙅‍♀️ Cosmetics aren't FDA approved, so that claim can get you flagged even if the brand uses it. Best to skip it." },
  { key: 'off-platform', q: 'In a Shop video, it\'s fine to say "it\'s cheaper on Amazon, link in bio."',
    a: '**FALSE** 🙅‍♀️ Sending buyers off TikTok in a Shop video is a fast way to get a violation. Keep every sale on the yellow basket 🛒' },
  { key: 'fake-discount', q: "Mentioning a discount that isn't actually live can get your video flagged.",
    a: '**TRUE** ✅ Prices and deals in your video have to match what buyers see at checkout. Double-check before you post 💅' },
  { key: 'price-match', q: "If the price in your video doesn't match the listing, nothing happens.",
    a: "**FALSE** 🙅‍♀️ Mismatched pricing reads as misleading. Say \"check the price in the basket\" if you're not sure it'll stay the same ✨" },
  { key: 'guaranteed-results', q: 'Promising "guaranteed results in 7 days" is a safe way to boost conversions.',
    a: "**FALSE** 🙅‍♀️ Guarantees and exaggerated results are a classic violation. Share YOUR experience instead: \"after a week, here's what I noticed\" 💕" },
];

export function localNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: DROP_TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { weekday: parts.weekday, hour: Number(parts.hour), date: `${parts.year}-${parts.month}-${parts.day}`, day: Number(parts.day) };
}
const localDate = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: DROP_TZ }).format(new Date(t));

export const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Turns free-text deadlines like "Friday, Oct 24" or "10/24" into an end-of-day timestamp (best effort)
export function parseDeadline(text) {
  const s = String(text || '').toLowerCase();
  let m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})/);
  let month; let day;
  if (m) { month = MONTHS.indexOf(m[1]); day = Number(m[2]); } else {
    m = s.match(/\b(\d{1,2})\/(\d{1,2})\b/);
    if (!m) return null;
    month = Number(m[1]) - 1; day = Number(m[2]);
  }
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const now = new Date();
  let year = now.getUTCFullYear();
  let end = new Date(Date.UTC(year, month, day + 1, 4, 0)); // ~midnight Eastern
  if (end.getTime() < now.getTime() - 60 * 86400000) end = new Date(Date.UTC(year + 1, month, day + 1, 4, 0));
  return end;
}

export const YAP_CHANNEL_ID = '1560442127719338057';

export const dropFooter = { text: 'Miss Glow • Skinfluence' };

// Each builder returns { payload, ref, answer? } or null when there's nothing real to say
export const DROP_BUILDERS = {
  async closing(guild) {
    const { data: deals } = await supabase.from('brand_deals').select('*').eq('status', 'open').not('deadline', 'is', null);
    const now = Date.now();
    for (const d of deals || []) {
      const end = d.ends_at ? new Date(d.ends_at) : parseDeadline(d.deadline);
      if (!end || end.getTime() <= now || end.getTime() - now > 48 * 3600 * 1000) continue;
      const { data: done } = await supabase.from('drops').select('id').eq('kind', 'closing').eq('ref', d.id).limit(1);
      if (done?.length) continue;
      const { count } = await supabase.from('deal_applications').select('id', { count: 'exact', head: true }).eq('deal_id', d.id);
      const link = d.message_id ? `https://discord.com/channels/${guild.id}/${d.post_channel_id}/${d.message_id}` : null;
      const embed = new EmbedBuilder().setColor(config.colors.mocha)
        .setDescription([
          `⏰ **${d.title}** closes **${d.deadline}**${count ? ` and **${count}** of you already applied` : ''}.`,
          '',
          `One tap to apply in <#${d.post_channel_id}>. Worth a look if it fits you.`,
        ].join('\n'))
        .setFooter(dropFooter);
      const components = link ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('See the deal').setEmoji('💌').setStyle(ButtonStyle.Link).setURL(link),
      )] : [];
      return { payload: { embeds: [embed], components }, ref: d.id };
    }
    return null;
  },

  async shoutout() {
    const { data: deals } = await supabase.from('brand_deals').select('id,title,status').eq('status', 'closed').order('created_at', { ascending: false }).limit(10);
    for (const d of deals || []) {
      const { data: done } = await supabase.from('drops').select('id').eq('kind', 'shoutout').eq('ref', d.id).limit(1);
      if (done?.length) continue;
      const { count } = await supabase.from('deal_applications').select('id', { count: 'exact', head: true }).eq('deal_id', d.id).eq('status', 'approved');
      if (!count) continue;
      const embed = new EmbedBuilder().setColor(config.colors.mauve)
        .setDescription([
          `👑 **${count} Skinfluence ${count === 1 ? 'creator' : 'creators'}** just got approved for **${d.title}**.`,
          '',
          'Congrats to everyone selected. More deals are coming soon ✨',
        ].join('\n'))
        .setFooter(dropFooter);
      return { payload: { embeds: [embed] }, ref: d.id };
    }
    return null;
  },

  async finish(guild, used) {
    const fresh = FINISH_PROMPTS.filter((p) => !used.has(`finish:${p}`));
    const prompt = (fresh.length ? fresh : FINISH_PROMPTS)[Math.floor(Math.random() * (fresh.length || FINISH_PROMPTS.length))];
    return {
      payload: { content: `Finish this sentence 💭\n\n**"${prompt}"**\n\nBrands read this channel too 👀` },
      ref: prompt,
    };
  },

  async confession(guild, used) {
    const fresh = CONFESSIONS.filter((c) => !used.has(`confession:${c}`));
    const pick = (fresh.length ? fresh : CONFESSIONS)[Math.floor(Math.random() * (fresh.length || CONFESSIONS.length))];
    return { payload: { content: pick }, ref: pick };
  },

  async truefalse(guild, used) {
    const fresh = TRUE_FALSE.filter((t) => !used.has(`truefalse:${t.key}`));
    const pick = (fresh.length ? fresh : TRUE_FALSE)[Math.floor(Math.random() * (fresh.length || TRUE_FALSE.length))];
    return {
      payload: { content: `🤔 **True or false?**\n\n${pick.q}\n\nAnswer below before you peek at the replies 👇 I'll drop the answer in 2 hours.` },
      ref: pick.key,
      answer: pick.a,
    };
  },

  async protip(guild) {
    const { data: recent, error } = await supabase.from('drops').select('ref').eq('kind', 'protip').order('posted_at', { ascending: false }).limit(TIP_MEMORY);
    if (error) throw error;
    const tip = pickTip(recent.map((r) => r.ref));
    const registered = await guild.commands.fetch().catch(() => null);
    const cmd = commandMention(registered && new Map(registered.map((c) => [c.name, c.id])));
    const embed = new EmbedBuilder().setColor(config.colors.mauve)
      .setTitle(`💡 Pro tip: ${tip.title}`)
      .setDescription(tip.body(cmd, { limit: FM_USER_DAILY }).join('\n\n'))
      .setFooter(dropFooter);
    return { payload: { embeds: [embed] }, ref: tip.key };
  },

  async receipts(guild) {
    const money = findChannel(guild, 'MONEY_MOVES_CHANNEL_ID', 'money-moves');
    if (!money) return null;
    return {
      payload: { content: `🧾 **Receipts Friday.**\n\nDrop your best commission screenshot from this week in <#${money.id}>. Every win counts, big or small 💸\n\nI'll react to every single one.` },
      ref: localNow().date,
    };
  },

  async glowreport() {
    const { data: creators } = await supabase.from('creators').select('gmv_30d_fastmoss').not('gmv_30d_fastmoss', 'is', null);
    const checked = (creators || []).filter((c) => Number(c.gmv_30d_fastmoss) > 0);
    if (checked.length < 5) return null; // not enough real data to brag about yet
    const total = checked.reduce((s, c) => s + Number(c.gmv_30d_fastmoss), 0);
    const itGirls = checked.filter((c) => Number(c.gmv_30d_fastmoss) >= 5000).length;
    const embed = new EmbedBuilder().setColor(config.colors.mauve)
      .setTitle('✨ Monthly glow report')
      .setDescription([
        `Skinfluence creators I've checked did **${usd(total)}** in GMV over their last 28 days, combined.`,
        itGirls ? `**${itGirls}** of you are It Girl or above 💅` : null,
        '',
        'Pretty ambitious looks good on all of you 👑',
        '',
        'Want your own numbers? Run `/gmv-stats` 💌',
      ].filter((x) => x !== null).join('\n'))
      .setFooter(dropFooter);
    return { payload: { embeds: [embed] }, ref: localNow().date.slice(0, 7) };
  },
};

export async function postDrop(guild, kind, { force = false } = {}) {
  const channel = findChannel(guild, 'GIRL_TALK_CHANNEL_ID', 'yap', YAP_CHANNEL_ID);
  if (!channel) return { ok: false, reason: "I can't find #yap" };
  const { data: recent } = await supabase.from('drops').select('kind, ref').gte('posted_at', new Date(Date.now() - 30 * 86400000).toISOString());
  const used = new Set((recent || []).map((r) => `${r.kind}:${r.ref}`));
  const built = await DROP_BUILDERS[kind](guild, used);
  if (!built) return { ok: false, reason: 'nothing real to post for that one right now' };
  const msg = await channel.send({ ...built.payload, allowedMentions: { parse: [] } });
  const { error } = await supabase.from('drops').insert({
    kind, ref: built.ref, channel_id: channel.id, message_id: msg.id,
    answer_text: built.answer || null,
    answer_due_at: built.answer ? new Date(Date.now() + 2 * 3600 * 1000).toISOString() : null,
  });
  if (error) logError('drops-save', error, { kind });
  console.log(`[drops] posted ${kind}${force ? ' (manual)' : ''}`);
  return { ok: true, url: msg.url };
}

// True/false answers, 2 hours later, as a reply to the original post
export async function postDueAnswers(guild) {
  const { data: due } = await supabase.from('drops').select('*').eq('answered', false).not('answer_due_at', 'is', null).lte('answer_due_at', new Date().toISOString());
  for (const d of due || []) {
    const channel = guild.channels.cache.get(d.channel_id);
    const original = channel ? await channel.messages.fetch(d.message_id).catch(() => null) : null;
    if (original) await original.reply({ content: `Here's the answer 👇\n\n${d.answer_text}`, allowedMentions: { parse: [] } }).catch(() => {});
    await supabase.from('drops').update({ answered: true }).eq('id', d.id);
  }
}

const lastDrop = async (tips) => {
  const q = supabase.from('drops').select('kind, posted_at');
  const { data, error } = await (tips ? q.eq('kind', 'protip') : q.neq('kind', 'protip')).order('posted_at', { ascending: false }).limit(1);
  if (error) throw error; // never guess: a wrong "nothing posted yet" would post again every run
  return data[0] || null;
};
const minutesSinceHuman = async (channel) => {
  const msgs = await channel.messages.fetch({ limit: 30 }).catch(() => null);
  const human = msgs?.find((m) => !m.author.bot);
  return human ? (Date.now() - human.createdTimestamp) / MIN : Infinity;
};

// One pro tip every day, weekends included
export async function runProTip(guild) {
  const now = localNow();
  if (now.hour < TIP_START_HOUR || now.hour >= 22) return;
  const last = await lastDrop(true);
  if (last && localDate(last.posted_at) === now.date) return;
  if (now.hour < TIP_FORCE_HOUR) {
    const drop = await lastDrop(false);
    if (drop && Date.now() - new Date(drop.posted_at) < 120 * MIN) return; // keep it apart from today's engagement drop
    const channel = findChannel(guild, 'GIRL_TALK_CHANNEL_ID', 'yap', YAP_CHANNEL_ID);
    if (channel && await minutesSinceHuman(channel) < 15) return;
  }
  await postDrop(guild, 'protip');
}

export let dropsRunning = false;
export async function runDrops(guild) {
  if (!supabase || dropsRunning) return;
  dropsRunning = true;
  try {
    await postDueAnswers(guild);
    await runProTip(guild).catch((e) => logError('pro-tip', e));
    const now = localNow();
    if (['Sat', 'Sun'].includes(now.weekday) || now.hour < DROP_START_HOUR || now.hour >= DROP_END_HOUR) return;

    // At most one engagement drop every other day, and not right after a pro tip
    const last = await lastDrop(false);
    if (last && daysApart(localDate(last.posted_at), now.date) < DROP_EVERY_DAYS) return;
    const tip = await lastDrop(true);
    if (tip && Date.now() - new Date(tip.posted_at) < 120 * MIN) return;

    // Only post if the girls have been chatting in the last 24h, and never mid-conversation
    const channel = findChannel(guild, 'GIRL_TALK_CHANNEL_ID', 'yap', YAP_CHANNEL_ID);
    if (!channel) return;
    const quiet = await minutesSinceHuman(channel);
    if (quiet > 24 * 60 || quiet < 15) return;

    // Pick what to post: special days first, then real deal news, then rotate conversation starters
    const order = [];
    if (now.day <= 7) order.push('glowreport'); // first drop of the month, whichever day that lands on
    if (now.weekday === 'Fri') order.push('receipts');
    order.push('closing', 'shoutout');
    const starters = ['finish', 'confession', 'truefalse'].filter((k) => k !== last?.kind)
      .sort(() => Math.random() - 0.5);
    order.push(...starters);

    for (const kind of order) {
      if (kind === 'glowreport') {
        const { data: done } = await supabase.from('drops').select('id').eq('kind', 'glowreport').eq('ref', now.date.slice(0, 7)).limit(1);
        if (done?.length) continue;
      }
      const res = await postDrop(guild, kind);
      if (res.ok) break;
    }
  } catch (err) {
    console.error('[drops] run failed', err);
  } finally {
    dropsRunning = false;
  }
}

// /drop: team can fire any drop manually (skips the daily rules)
export async function cmdDrop(interaction) {
  if (!requireStaff(interaction)) return;
  await interaction.deferReply({ flags: EPHEMERAL });
  const res = await postDrop(interaction.guild, interaction.options.getString('type'), { force: true });
  return interaction.editReply({ content: res.ok ? `Posted ✨ [Jump to it](${res.url})` : `Skipped: ${res.reason} 🙈` });
}

// React to every receipt dropped in #money-moves
export async function reactToReceipt(message) {
  if (message.author.bot || !message.guild || !message.attachments.size) return;
  const money = findChannel(message.guild, 'MONEY_MOVES_CHANNEL_ID', 'money-moves');
  if (!money || message.channel.id !== money.id) return;
  for (const e of ['💸', '👑']) await message.react(e).catch(() => {});
}
