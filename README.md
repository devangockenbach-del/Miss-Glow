# Miss Glow

The Skinfluence Discord bot. Runs on Railway (project `mrs-glow`), stores data in Supabase (project `skinfluence`).

## Deploying

Push to `main`. Railway builds it (`bun install`, then `bun run check`, which fails the deploy if the code doesn't build) and restarts the bot. The GitHub `check` workflow runs the same build on every push and pull request.

To undo a bad deploy: Railway > mrs-glow > Deployments > pick the last good one > Redeploy. Or revert the commit on GitHub.

Package versions are pinned in `package.json` and `bun.lock`, so every deploy installs the same code.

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

Optional: FASTMOSS_DAILY_CAP, FASTMOSS_USER_DAILY_LIMIT, FASTMOSS_RECHECK_DAILY, VIRALS_CHANNEL_ID, VIRALS_HOUR, DROP_START_HOUR, DROP_END_HOUR, DROP_TIMEZONE.

## History

Before Dec 18, 2026 the code lived in the Supabase table `bot_code` and was loaded at boot. Those rows are kept as an archive only; editing them no longer changes the bot.
