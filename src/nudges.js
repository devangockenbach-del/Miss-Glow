import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { config } from './core/config.js';
import { supabase } from './core/db.js';
import { channelUrl, isStaffMember, log } from './core/discord.js';
import { HOUR, sleep } from './core/format.js';
import { glowKnownIds, onboardingNudge, refreshOnboardingSubs } from './firstGlow.js';

export function verifyNudge(member, kind, openDeals, started) {
  const name = member.user.globalName || member.user.username;
  const button = new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('💖')
    .setLabel(started ? 'Finish verifying' : 'Verify me')
    .setURL(channelUrl(member.guild.id, config.startHereChannelId));
  const dealsLine = openDeals > 0
    ? `There ${openDeals === 1 ? 'is **1 brand deal**' : `are **${openDeals} brand deals**`} open right now, and verified creators can apply.`
    : 'Brand deals, PR packages and creator challenges open up once you verify.';
  const embed = kind === 'verify24'
    ? new EmbedBuilder().setColor(config.colors.mauve)
      .setTitle(`Your spot is saved, ${name} 💌`)
      .setDescription([
        started ? "You started verifying but didn't quite finish." : "You joined Skinfluence but haven't verified yet.",
        '',
        dealsLine,
        '',
        'It takes about a minute.',
      ].join('\n'))
    : new EmbedBuilder().setColor(config.colors.mocha)
      .setTitle('One last reminder 🕊️')
      .setDescription([
        `Hi ${name}, here's what's been happening in Skinfluence this week.`,
        '',
        dealsLine,
        '',
        "Whenever you're ready, verification takes about a minute. This is my last reminder.",
      ].join('\n'));
  embed.setFooter({ text: 'Skinfluence • Pretty ambitious.' });
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)] };
}

export let nudgeRunning = false;
export async function runNudges(guild) {
  if (!supabase || nudgeRunning) return;
  nudgeRunning = true;
  try {
    const now = Date.now();
    const [{ data: sent }, { count: openDeals }, members, { data: profs }, { data: startedRows }] = await Promise.all([
      supabase.from('nudges').select('discord_id, kind'),
      supabase.from('brand_deals').select('id', { count: 'exact', head: true }).eq('status', 'open'),
      guild.members.fetch(),
      supabase.from('creators').select('discord_id').not('verified_at', 'is', null),
      supabase.from('discord_members').select('discord_id').not('verify_started_at', 'is', null),
    ]);
    const verifiedIds = new Set((profs || []).map((r) => r.discord_id));
    const startedIds = new Set((startedRows || []).map((r) => String(r.discord_id)));
    const already = new Set((sent || []).map((r) => `${r.discord_id}:${r.kind}`));
    const stats = { verify24: 0, verify72: 0, onboarding: 0 };
    const record = async (id, kind, delivered) => {
      await supabase.from('nudges').insert({ discord_id: id, kind, delivered }).then(() => {}, () => {});
      already.add(`${id}:${kind}`);
      if (delivered) stats[kind] += 1;
    };

    // 1. Joined but never verified (24h, then 72h; only recent joiners)
    for (const m of members.values()) {
      if (m.user.bot || verifiedIds.has(m.id) || isStaffMember(m)) continue;
      const age = now - (m.joinedTimestamp || now);
      if (age > 14 * 24 * HOUR) continue;
      let kind = null;
      if (age >= 72 * HOUR && !already.has(`${m.id}:verify72`)) kind = 'verify72';
      else if (age >= 24 * HOUR && age < 72 * HOUR && !already.has(`${m.id}:verify24`)) kind = 'verify24';
      if (!kind) continue;
      const ok = await m.send(verifyNudge(m, kind, openDeals || 0, startedIds.has(m.id))).then(() => true).catch(() => false);
      await record(m.id, kind, ok);
      await sleep(1500);
    }

    // 2. Verified 24h+ ago but never tapped Interested on the onboarding call
    const subs = await refreshOnboardingSubs(guild, 0);
    if (subs.event) {
      const { data: recent } = await supabase.from('creators').select('discord_id, full_name, verified_at')
        .lte('verified_at', new Date(now - 24 * HOUR).toISOString())
        .gte('verified_at', new Date(now - 30 * 24 * HOUR).toISOString());
      const glowKnown = await glowKnownIds();
      for (const c of recent || []) {
        if (subs.ids.has(c.discord_id) || glowKnown.has(c.discord_id) || already.has(`${c.discord_id}:onboarding`)) continue;
        const m = members.get(c.discord_id);
        if (!m || isStaffMember(m)) continue;
        const ok = await m.send(onboardingNudge(m, c, subs.event)).then(() => true).catch(() => false);
        await record(c.discord_id, 'onboarding', ok);
        await sleep(1500);
      }
    }

    const total = stats.verify24 + stats.verify72 + stats.onboarding;
    if (total) {
      await log(guild, {
        content: `💌 Nudges sent: ${stats.verify24} at 24h · ${stats.verify72} at 72h (still unverified) · ${stats.onboarding} onboarding call reminders`,
      });
    }
  } catch (err) {
    console.error('[nudges] run failed', err);
  } finally {
    nudgeRunning = false;
  }
}
