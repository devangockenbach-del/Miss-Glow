// Groups brand deal applications by brand for /app-stats. Pure functions, no Discord or database calls.

// Deals only have a free-text title, so "🚨 BANGER RETAINER CAMPAIGN: SACHEU 🚨" has to become "SACHEU"
const NOISE = /\b(last chance|only|retainers?|campaigns?|opportunity|opportunities|viral|banger|brand deal|paid|collab|x (creatify|skinfluence))\b/gi;
export function brandName(title) {
  const raw = String(title || '').normalize('NFKC').replace(/’/g, "'").trim();
  const name = raw
    .split(/\n|\(|\bmonth\s*\d+/i)[0]
    .replace(NOISE, ' ')
    .replace(/[^\p{L}\p{N}'&./+-]+/gu, ' ')
    .trim();
  return (name || raw || 'Untitled').slice(0, 60);
}
const words = (name) => name.toLowerCase().split(/[\s/]+/);

// Deals are the same brand if they share a review channel or their names start with the same word
export function groupDeals(deals) {
  const groups = [];
  for (const deal of deals) {
    const name = brandName(deal.title);
    const first = words(name)[0];
    const hits = groups.filter((g) => (deal.submissions_channel_id && g.channels.has(deal.submissions_channel_id)) || g.firsts.has(first));
    const group = hits[0] || { ids: new Set(), names: [], channels: new Set(), firsts: new Set() };
    if (!hits.length) groups.push(group);
    for (const other of hits.slice(1)) {
      other.ids.forEach((v) => group.ids.add(v));
      other.channels.forEach((v) => group.channels.add(v));
      other.firsts.forEach((v) => group.firsts.add(v));
      group.names.push(...other.names);
      groups.splice(groups.indexOf(other), 1);
    }
    group.ids.add(deal.id);
    group.names.push(name);
    group.firsts.add(first);
    if (deal.submissions_channel_id) group.channels.add(deal.submissions_channel_id);
  }
  return groups.map((g) => {
    // "Forchics Foundation" + "Forchics Perfume" -> "Forchics"
    const parts = g.names.map((n) => n.split(/\s+/));
    let n = 0;
    while (parts.every((p) => p[n] && p[n].toLowerCase() === parts[0][n]?.toLowerCase())) n += 1;
    return { brand: n ? parts[0].slice(0, n).join(' ') : g.names[0], ids: g.ids };
  });
}

// gmvById: discord_id -> account GMV (null/missing = no GMV on file, left out of the average)
export function brandStats({ deals, applications, gmvById, staffIds = new Set() }) {
  const apps = applications.filter((a) => !staffIds.has(a.discord_id));
  const applied = new Set(apps.map((a) => a.deal_id));
  return groupDeals(deals.filter((d) => applied.has(d.id))).map(({ brand, ids }) => {
    const mine = apps.filter((a) => ids.has(a.deal_id));
    const creatorsWith = (status) => new Set(mine.filter((a) => a.status === status).map((a) => a.discord_id));
    const count = (status) => mine.filter((a) => a.status === status).length;
    const creators = new Set(mine.map((a) => a.discord_id));
    const approved = creatorsWith('approved');
    const floaters = [...creatorsWith('floater')].filter((id) => !approved.has(id)).length;
    const gmvs = [...creators].map((id) => gmvById.get(id)).filter((g) => g != null).map(Number);
    return {
      brand,
      applications: mine.length,
      creators: creators.size,
      avgGmv: gmvs.length ? gmvs.reduce((s, g) => s + g, 0) / gmvs.length : null,
      withGmv: gmvs.length,
      accepted: approved.size + floaters,
      floaters,
      pending: count('pending'),
      waitlisted: count('waitlisted'),
      passed: count('passed'),
    };
  }).sort((a, b) => b.applications - a.applications || a.brand.localeCompare(b.brand));
}
