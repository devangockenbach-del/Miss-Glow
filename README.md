# Miss Glow

The Skinfluence Discord bot. Runs on Railway (project `mrs-glow`), stores data in Supabase (project `skinfluence`).

## Deploying

Push to `main`. Railway builds it (`bun install`, then `bun run check`, which fails the deploy if the code doesn't build) and restarts the bot. The GitHub `check` workflow runs the build and `bun test` on every push and pull request. Make changes on a branch and merge through a pull request so the check runs first.

Railway hears about pushes through its GitHub app (github.com/apps/railway-app), which must have access to this repo.

To undo a bad deploy: Railway > mrs-glow > Deployments > pick the last good one > Redeploy. Or revert the commit on GitHub.

Package versions are pinned in `package.json` and `bun.lock`, so every deploy installs the same code.

## Where things live

| File | What it does |
| --- | --- |
| `src/index.js` | Startup: registers commands, schedules jobs, wires Discord events |
| `src/router.js` | Maps every slash command, button, form and autocomplete to its handler |
| `src/commands.js` | Slash command definitions |
| `src/core/` | Config, Supabase client, Discord client + logging, formatting helpers |
| `src/verify.js` | Verification pop-up form, #start-here panel, /unverified, old-channel cleanup |
| `src/creators/` | TikTok accounts (/accounts), validation, creator card and /export |
| `src/fastmoss/` | FastMoss client, GMV lookups and recheck, /gmv-stats /topvideos /topbrands |
| `src/deals.js` | Brand deals: post, apply, Approve / Floater / Pass, close (by hand or at the end date), /app-stats |
| `src/priority.js` | Tags the community head in #priority-creators when a creator verifies with $30K+ GMV |
| `src/brandStats.js` | Groups applications by brand for /app-stats |
| `src/tickets.js` | Ticket panels and tickets |
| `src/embeds.js` | /embed and /embed-edit |
| `src/firstGlow.js` | The First Glow onboarding session |
| `src/proTips.js` | The daily pro tips in #yap. Add or edit tips here |
| `src/nudges.js`, `src/drops.js`, `src/virals.js`, `src/referrals.js`, `src/joins.js`, `src/purge.js` | One feature each |
| `src/sync.js` | Discord member + Growi roster/campaign sync |
| `src/campaignRoles.js` | /campaign role |

Adding a command: define it in `src/commands.js`, write the handler in its feature file, add one line to the matching table in `src/router.js`, and add a case to `test/router.test.js`.

## Running locally

```
bun install
cp .env.example .env   # fill in values
bun --env-file=.env src/index.js
```

## Environment variables (set in Railway)

| Name | What it is |
| --- | --- |
| DISCORD_TOKEN, CLIENT_ID, GUILD_ID | Bot login and server |
| VERIFIED_ROLE_ID, STAFF_ROLE_ID | Roles |
| START_HERE_CHANNEL_ID, LOG_CHANNEL_ID | Channels |
| TICKET_CATEGORY_ID, TICKET_DELETE_MINUTES | Old verify channels (kept for cleanup) |
| ONBOARDING_CALL_URL | Required at boot |
| SUPABASE_URL, SUPABASE_SERVICE_KEY | Database |
| GROWI_API_KEY | Growi roster and campaign sync |
| FASTMOSS_API_KEY | FastMoss GMV lookups |

Optional: FASTMOSS_DAILY_CAP (default 150), FASTMOSS_USER_DAILY_LIMIT, FASTMOSS_RECHECK_DAILY, PRIORITY_CHANNEL_ID, COMMUNITY_HEAD_ID, VIRALS_CHANNEL_ID, VIRALS_HOUR, DROP_START_HOUR, DROP_END_HOUR, DROP_TIMEZONE.

## History

Before Dec 18, 2026 the code lived in the Supabase table `bot_code` and was loaded at boot. Those rows are kept as an archive only; editing them no longer changes the bot.
