import { EmbedBuilder } from 'discord.js';
import { EPHEMERAL, config } from '../core/config.js';
import { canUseData, isStaffMember } from '../core/discord.js';
import { compact, lastCompletedMonth, lastCompletedWeek, pct, trunc, usd } from '../core/format.js';
import { getAccounts, getCreatorHandle } from '../creators/accounts.js';
import { parseHandle } from '../creators/validation.js';
import { BEAUTY_CATEGORY_ID, cached, checksLeft, fmCache, fmCall, quotaBlock, spend } from './client.js';
import { getCreatorStats, saveFastmossGmv } from './gmv.js';

export function hypeLine(gmv) {
  if (gmv >= 100000) return 'Top-tier numbers. Brands notice accounts like this 👑';
  if (gmv >= 10000) return 'Strong month. Keep the momentum going 💸';
  if (gmv >= 1000) return "Solid progress. Keep posting consistently ✨";
  return 'Every account starts here. Consistent posting is what moves this number 💖';
}

// /gmv-stats
export async function cmdGmvStats(interaction) {
  const staff = isStaffMember(interaction.member);
  const share = interaction.options.getBoolean('share') || false;
  const requested = interaction.options.getString('handle');
  const accountPick = interaction.options.getString('account');

  if (requested && !staff) {
    return interaction.reply({ content: 'Checking other creators is team-only. Run `/gmv-stats` with no handle to see yours.', flags: EPHEMERAL });
  }
  let handle;
  let ownAccount = false;
  if (!requested && accountPick) {
    const mine = await getAccounts(interaction.user.id);
    const parsed = parseHandle(accountPick);
    const match = parsed.ok && mine.find((a) => a.tiktok_handle === parsed.value);
    if (!match) return interaction.reply({ content: "That account isn't connected to your profile. Check `/accounts list`.", flags: EPHEMERAL });
    handle = match.tiktok_handle;
    ownAccount = true;
  } else if (requested) {
    const parsed = parseHandle(requested);
    if (!parsed.ok) return interaction.reply({ content: "That doesn't look like a TikTok handle. Try `@yourname`.", flags: EPHEMERAL });
    handle = parsed.value;
  } else {
    handle = await getCreatorHandle(interaction.user.id);
    ownAccount = true;
    if (!handle) {
      return interaction.reply({ content: "I don't have your TikTok handle yet. Verify in #start-here first and I'll pull your stats.", flags: EPHEMERAL });
    }
  }

  await interaction.deferReply(share ? {} : { flags: EPHEMERAL });
  if (!fmCache.has(`creator:${handle}`) || !fmCache.has(`creatorproducts:${handle}`)) {
    const blocked = quotaBlock(interaction.user.id, staff);
    if (blocked) return interaction.editReply({ content: blocked });
  }
  const stats = await getCreatorStats(handle, () => spend(interaction.user.id));
  const row = stats?.row;
  if (!row) {
    return interaction.editReply({ content: `I couldn't find **@${handle}** in the TikTok Shop data yet. Newer or smaller accounts can take a little while to show up, so check back in a few days.` });
  }
  const c = row.creator || {};
  const cs = row.commerce_summary || {};
  const female = row.audience_summary?.gender_distribution?.find((g) => g.gender === 'female')?.percentage;
  const topAge = [...(row.audience_summary?.age_distribution || [])].sort((a, b) => b.percentage - a.percentage)[0];

  if (ownAccount) saveFastmossGmv(interaction.user.id, stats.gmv28, handle, row.creator?.uid).catch(() => {});

  const embed = new EmbedBuilder()
    .setColor(config.colors.mauve)
    .setTitle(`@${c.unique_id || handle}'s glow report 💅`)
    .setURL(`https://www.tiktok.com/@${c.unique_id || handle}`)
    .setDescription(hypeLine(stats.gmv28))
    .addFields(
      { name: '💸 GMV (last 28 days)', value: usd(stats.gmv28), inline: true },
      { name: '🛍️ Units sold (28d)', value: compact(cs.day28_units_sold), inline: true },
      { name: '🎬 Videos posted (28d)', value: compact(cs.day28_video_count), inline: true },
      { name: '👀 Avg views per video', value: compact(cs.video_avg_play_count), inline: true },
      { name: '💕 Engagement rate', value: `${Number(cs.engagement_rate_percent || 0).toFixed(2)}%`, inline: true },
      { name: '👯 Followers', value: `${compact(c.follower_count)} (${cs.day28_follower_count >= 0 ? '+' : ''}${compact(cs.day28_follower_count)} in 28d)`, inline: true },
      { name: '👑 Lifetime GMV', value: usd(stats.lifetimeGmv), inline: true },
      { name: '📺 LIVE GMV (28d)', value: usd(cs.day28_live_gmv), inline: true },
      {
        name: '🎯 Your audience',
        value: female != null ? `${Math.round(female)}% women${topAge ? `, mostly ${topAge.age_range}` : ''}` : 'Not enough data yet',
        inline: true,
      },
    )
    .setFooter({ text: `Data via FastMoss, updated daily • ${checksLeft(interaction.user.id, staff)}` });
  if (stats.glitchGmv > 0) {
    embed.addFields({ name: '🔍 Heads up', value: `I removed ${usd(stats.glitchGmv)} from your GMV. A product you sold is listed at a placeholder price (like $3,000), so the raw data overcounts it.` });
  }
  if (c.avatar) embed.setThumbnail(c.avatar);
  return interaction.editReply({ embeds: [embed] });
}

// /topvideos  (brand -> shop -> videos selling that shop's products)
export const firstPrice = (price) => {
  const m = String(price || '').match(/[\d,.]+/);
  return m ? parseFloat(m[0].replace(/,/g, '')) : 0;
};

export async function cmdTopVideos(interaction) {
  const staff = isStaffMember(interaction.member);
  const share = interaction.options.getBoolean('share') || false;
  const brand = interaction.options.getString('brand').trim();
  const days = interaction.options.getInteger('days') === 7 ? 7 : 28;

  await interaction.deferReply(share ? {} : { flags: EPHEMERAL });
  const shopKey = `shop:${brand.toLowerCase()}`;
  const needsCall = !fmCache.has(shopKey) || !fmCache.has(`shopvideos:${brand.toLowerCase()}:${days}`);
  if (needsCall) {
    const blocked = quotaBlock(interaction.user.id, staff);
    if (blocked) return interaction.editReply({ content: blocked });
  }

  // 1. Find the brand's US shop (cached for a week)
  const shopRes = await cached(shopKey, 168, () =>
    fmCall('shop_search', { keywords: brand, filter: { region: 'US' }, orderby: [{ field: 'day7_gmv', order: 'desc' }], pagesize: 1 }),
  );
  if (!shopRes.fromCache) spend(interaction.user.id);
  const shop = shopRes.data?.shops?.[0];
  if (!shop?.seller_id) {
    return interaction.editReply({ content: `I couldn't find a TikTok Shop for **${brand}**. Try the exact shop name (like "medicube" or "Dr.Melaxin").` });
  }
  const shopName = shop.brand_name || shop.shop_name || brand;

  // 2. Videos selling that shop's products, ranked by units sold in the window
  const vidRes = await cached(`shopvideos:${brand.toLowerCase()}:${days}`, 6, () =>
    fmCall('shop_video_analysis', {
      filter: { seller_id: shop.seller_id, time_range_days: days },
      orderby: [{ field: 'units_sold', order: 'desc' }],
      pagesize: 5,
    }),
  );
  if (!vidRes.fromCache) spend(interaction.user.id);

  const items = vidRes.data?.videos?.items || [];
  if (!items.length) {
    return interaction.editReply({ content: `No selling videos for **${shopName}** in the last ${days} days.` });
  }
  const lines = items.map((v, i) => {
    const handle = v.creator_handle || 'unknown';
    const product = v.linked_products?.[0];
    const priceLooksFake = firstPrice(product?.price) >= 1000; // placeholder price inflates GMV
    const gmv = priceLooksFake ? 'GMV n/a' : `${usd(v.commerce_metrics?.video_gmv)} GMV`;
    const ad = v.traffic_flags?.is_ad ? ' · 💰 boosted w/ ads' : '';
    const url = `https://www.tiktok.com/@${handle}/video/${v.video_id}`;
    return [
      `**${i + 1}. @${handle}**`,
      `🛍️ ${compact(v.commerce_metrics?.video_units_sold)} sold · 💸 ${gmv} · 👀 ${compact(v.engagement_metrics?.play_count)} views${ad}`,
      `${product?.title ? `🛒 ${trunc(product.title, 70)}\n` : ''}[Watch the video](${url})`,
    ].join('\n');
  });
  const brandLine = shop.units_sold_last_7d ? `**${shopName}** sold ${compact(shop.units_sold_last_7d)} units last week 👀\n\n` : '';
  const embed = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setTitle(`Top ${shopName} videos, last ${days} days 🎀`)
    .setDescription(`${brandLine}${lines.join('\n\n')}\n\nStudy the hooks, then put your own spin on them.`)
    .setFooter({ text: `US TikTok Shop • ranked by units sold in the last ${days} days • ${checksLeft(interaction.user.id, staff)}` });
  return interaction.editReply({ embeds: [embed] });
}

// /topbrands
export async function cmdTopBrands(interaction) {
  const staff = isStaffMember(interaction.member);
  const share = interaction.options.getBoolean('share') || false;
  const period = interaction.options.getString('period') || 'week';
  const category = interaction.options.getString('category') || 'beauty';
  const dateValue = period === 'month' ? lastCompletedMonth() : lastCompletedWeek();

  await interaction.deferReply(share ? {} : { flags: EPHEMERAL });
  const cacheKey = `brands:${period}:${dateValue}:${category}`;
  if (!fmCache.has(cacheKey)) {
    const blocked = quotaBlock(interaction.user.id, staff);
    if (blocked) return interaction.editReply({ content: blocked });
  }
  const filter = { date_type: period, date_value: dateValue, region: 'US' };
  if (category === 'beauty') filter.category_id = BEAUTY_CATEGORY_ID;
  const { data, fromCache } = await cached(cacheKey, 12, () =>
    fmCall('shop_rank_top_selling', { filter, orderby: [{ field: 'units_sold', order: 'desc' }], pagesize: 10 }),
  );
  if (!fromCache) spend(interaction.user.id);

  const list = data?.list || [];
  if (!list.length) {
    return interaction.editReply({ content: "The rankings for that period aren't ready yet. Try again in a bit." });
  }
  const lines = list.map((r, i) => {
    const m = r.ranking_metrics || {};
    const name = r.shop?.brand_name || r.shop?.shop_name || 'Unknown shop';
    // GMV jumping far faster than units = a placeholder price inflating GMV
    const gmvGlitch = (Number(m.gmv_growth_rate_percent) || 0) - (Number(m.units_sold_growth_rate_percent) || 0) > 100;
    const gmv = gmvGlitch ? 'GMV n/a (pricing glitch)' : `${usd(m.period_gmv)} GMV`;
    return `**${i + 1}. ${name}**\n🛍️ ${compact(m.period_units_sold)} sold (${pct(m.units_sold_growth_rate_percent)}) · 💸 ${gmv} · 👯 ${compact(m.linked_creator_count)} creators selling`;
  });
  const label = period === 'month' ? `month of ${dateValue}` : `week ${dateValue.split('-W')[1]}, ${dateValue.slice(0, 4)}`;
  const embed = new EmbedBuilder()
    .setColor(config.colors.mocha)
    .setTitle(`Top ${category === 'beauty' ? 'beauty' : 'TikTok Shop'} brands 👑 ${label}`)
    .setDescription(`${lines.join('\n\n')}\n\nLots of creators selling usually means an open affiliate program, so it's worth requesting a sample.`)
    .setFooter({ text: `US TikTok Shop • ranked by units sold • ${checksLeft(interaction.user.id, staff)}` });
  return interaction.editReply({ embeds: [embed] });
}

export async function runDataCommand(interaction, fn) {
  if (!canUseData(interaction.member)) {
    return interaction.reply({ content: 'Verify in #start-here first to unlock the data tools.', flags: EPHEMERAL });
  }
  try {
    return await fn(interaction);
  } catch (err) {
    console.error(`[fastmoss] /${interaction.commandName} failed`, err);
    const msg = { content: "I couldn't load the data right now. Try again in a few minutes." };
    if (interaction.deferred || interaction.replied) return interaction.editReply(msg).catch(() => {});
    return interaction.reply({ ...msg, flags: EPHEMERAL }).catch(() => {});
  }
}
